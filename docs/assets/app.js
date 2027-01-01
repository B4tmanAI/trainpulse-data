(function () {
  "use strict";

  const API_BASE = "https://rata.digitraffic.fi/api/v1";
  const TABS = ["tilanne", "asemat", "kartta", "junat", "kaavio", "tilastot"];
  const TAB_KEY = "tp-tab";
  const FAV_STATIONS_KEY = "tp-fav-stations";
  const FAV_TRAINS_KEY = "tp-fav-trains";

  const CAT_LABELS = {
    "Long-distance": "Kaukoliikenne",
    Commuter: "Lähiliikenne",
    Cargo: "Tavaraliikenne",
    Locomotive: "Veturi",
    Shunting: "Vaihtotyö",
    "On-track machines": "Ratatyökone",
    "Test drive": "Koeajo",
  };
  const WEEKDAY_LABELS = ["Ma", "Ti", "Ke", "To", "Pe", "La", "Su"];
  const MONTH_LABELS = ["Tammi", "Helmi", "Maalis", "Huhti", "Touko", "Kesä", "Heinä", "Elo", "Syys", "Loka", "Marras", "Joulu"];
  const BUCKET_META = [
    { label: "Aikataulussa (≤ 5 min)", cls: "is-ok" },
    { label: "Pieni viive (6–15 min)", cls: "is-cargo" },
    { label: "Kohtalainen (16–30 min)", cls: "is-warn" },
    { label: "Merkittävä (31–60 min)", cls: "is-late" },
    { label: "Vakava (> 60 min)", cls: "is-late" },
  ];

  const SVG_NS = "http://www.w3.org/2000/svg";
  const $ = (id) => document.getElementById(id);

  const state = {
    activeTab: "tilanne",
    stations: [],
    stationMap: new Map(),
    liveTrains: [],
    messages: [],
    locations: [],
    lastLiveAt: null,
    statsUpdatedAt: null,
    liveCat: "PASSENGER",
    liveSort: { key: "delay", dir: "desc" },
    stationCat: "ALL",
    selectedStation: null,
    stationTrains: [],
    selectedTrain: null,
    selectedTrainDate: todayIso(),
    map: null,
    mapLayers: null,
    mapMarkersLayer: null,
    statsData: null,
    statsLoading: false,
    statsCat: "",
    statsYearFrom: "",
    statsYearTo: "",
    statsRes: "monthly",
    statsShowAvgDelay: false,
    timers: { live: null, station: null, map: null },
  };

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === "class") node.className = v;
        else if (k === "text") node.textContent = String(v);
        else if (k === "on") {
          for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
        } else if (v === true) {
          node.setAttribute(k, "");
        } else {
          node.setAttribute(k, String(v));
        }
      }
    }
    if (children) {
      for (const ch of Array.isArray(children) ? children : [children]) {
        if (ch == null || ch === false) continue;
        node.appendChild(typeof ch === "string" ? document.createTextNode(ch) : ch);
      }
    }
    return node;
  }

  function svgEl(tag, attrs, children) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null) continue;
        node.setAttribute(k, String(v));
      }
    }
    if (children) {
      for (const ch of Array.isArray(children) ? children : [children]) {
        if (ch) node.appendChild(ch);
      }
    }
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function todayIso() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function fmtNum(n) {
    return typeof n === "number" && Number.isFinite(n) ? n.toLocaleString("fi-FI") : "–";
  }

  function fmtPct(n) {
    return typeof n === "number" && Number.isFinite(n)
      ? `${n.toLocaleString("fi-FI", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %`
      : "–";
  }

  function fmtTime(iso) {
    if (!iso) return "–";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "–";
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}.${pad(d.getMinutes())}`;
  }

  function readStorageList(key) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function writeStorageList(key, list) {
    try {
      localStorage.setItem(key, JSON.stringify(list));
    } catch (e) {}
  }

  function stationName(code) {
    const st = state.stationMap.get(code);
    if (!st) return code || "–";
    return st.stationName.replace(" asema", "");
  }

  function stationLabel(code) {
    const st = state.stationMap.get(code);
    if (!st) return code || "–";
    return `${st.stationName.replace(" asema", "")} (${code})`;
  }

  function trainTitle(t) {
    if (t.commuterLineID) return `${t.commuterLineID} (${t.trainNumber})`;
    return `${t.trainType || ""} ${t.trainNumber}`.trim();
  }

  function maxTrainDelay(t) {
    let best = 0;
    const rows = t.timeTableRows || [];
    for (let i = 0; i < rows.length; i++) {
      const d = rows[i].differenceInMinutes;
      if (typeof d === "number" && d > best) best = d;
    }
    return best;
  }

  function trainRouteCodes(t) {
    const rows = t.timeTableRows || [];
    if (!rows.length) return { origin: "–", dest: "–" };
    return {
      origin: rows[0].stationShortCode || "–",
      dest: rows[rows.length - 1].stationShortCode || "–",
    };
  }

  function isPassengerTrain(t) {
    return (
      t.trainCategory !== "Cargo" &&
      t.trainCategory !== "Locomotive" &&
      t.trainCategory !== "Shunting" &&
      t.trainCategory !== "On-track machines" &&
      t.trainCategory !== "Test drive"
    );
  }

  function delayBadge(delay, cancelled) {
    if (cancelled) return el("span", { class: "tp-badge is-late", text: "Peruttu" });
    if (delay > 15) return el("span", { class: "tp-badge is-late", text: `+${delay} min` });
    if (delay > 5) return el("span", { class: "tp-badge is-warn", text: `+${delay} min` });
    if (delay > 0) return el("span", { class: "tp-badge", text: `+${delay} min` });
    return el("span", { class: "tp-badge is-ok", text: "Aikataulussa" });
  }

  function updateStatusChip() {
    const dot = $("dot");
    const text = $("statusText");
    if (!text) return;
    const candidates = [];
    if (state.lastLiveAt) candidates.push(state.lastLiveAt);
    if (state.statsUpdatedAt) candidates.push(state.statsUpdatedAt);
    candidates.sort((a, b) => b.getTime() - a.getTime());
    if (candidates.length && window.PulseUI && window.PulseUI.fmtUpdated) {
      text.textContent = window.PulseUI.fmtUpdated(candidates[0]);
      if (dot) {
        dot.classList.remove("warn");
        dot.classList.add("live");
      }
    }
  }

  function showTooltip(ev, lines) {
    const tip = $("tpTooltip");
    if (!tip) return;
    clear(tip);
    lines.forEach((ln, idx) => {
      tip.appendChild(el("div", { class: idx === 0 ? "mono" : "muted", text: ln }));
    });
    tip.hidden = false;
    const pad = 12;
    const x = Math.min(window.innerWidth - tip.offsetWidth - pad, ev.clientX + pad);
    const y = Math.min(window.innerHeight - tip.offsetHeight - pad, ev.clientY + pad);
    tip.style.setProperty("left", `${Math.max(pad, x)}px`);
    tip.style.setProperty("top", `${Math.max(pad, y)}px`);
  }

  function hideTooltip() {
    const tip = $("tpTooltip");
    if (tip) tip.hidden = true;
  }

  async function apiGet(path) {
    const res = await fetch(`${API_BASE}${path}`, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    state.lastLiveAt = new Date();
    updateStatusChip();
    return res.json();
  }

  async function loadStations() {
    if (state.stations.length) return state.stations;
    const data = await apiGet("/metadata/stations");
    data.sort((a, b) => a.stationName.localeCompare(b.stationName, "fi"));
    state.stations = data;
    state.stationMap = new Map(data.map((s) => [s.stationShortCode, s]));
    populateGraphSelects();
    return data;
  }

  function openTrainDetails(trainNumber, dateStr) {
    const d = dateStr || todayIso();
    $("trainNumInput").value = String(trainNumber);
    $("trainDateInput").value = d;
    tabsApi.goTab("junat");
    loadTrainDetails(Number(trainNumber), d);
  }

  function openStationBoard(code) {
    const st = state.stationMap.get(code);
    if (!st) return;
    selectStation(st);
    tabsApi.goTab("asemat");
  }

  // ---------- 1. TILANNEKUVA ----------
  async function refreshLiveDashboard() {
    try {
      const [trains, messages] = await Promise.all([
        apiGet("/live-trains"),
        apiGet("/passenger-information/active").catch(() => []),
        loadStations().catch(() => []),
      ]);
      state.liveTrains = Array.isArray(trains) ? trains : [];
      state.messages = Array.isArray(messages) ? messages : [];
      renderLiveDashboard();
      if (state.activeTab === "junat") renderAdvancedSearch();
    } catch (e) {
      $("liveTitle").textContent = "Yhteysvirhe Digitraffic-rajapintaan";
      $("liveText").textContent = "Reaaliaikaisia junatietoja ei saatu haettua. Yritetään uudelleen automaattisesti.";
    }
  }

  function renderKpi(label, value, sub) {
    return el("div", { class: "kpi" }, [
      el("span", { text: label }),
      el("b", { text: value }),
      sub ? el("span", { class: "delta", text: sub }) : null,
    ]);
  }

  function renderLiveDashboard() {
    const all = state.liveTrains;
    const passenger = all.filter(isPassengerTrain);
    const cargo = all.filter((t) => t.trainCategory === "Cargo");
    const delayed = all.filter((t) => maxTrainDelay(t) > 5);
    const avgDelay =
      all.length > 0
        ? all.reduce((s, t) => s + maxTrainDelay(t), 0) / all.length
        : 0;

    $("liveTitle").textContent = `${fmtNum(all.length)} junaa liikkeessä`;
    $("liveText").textContent =
      delayed.length > 0
        ? `${fmtNum(delayed.length)} junaa on yli 5 minuuttia myöhässä (${fmtPct((delayed.length / Math.max(1, all.length)) * 100)} matkalla olevista).`
        : "Kaikki matkalla olevat junat kulkevat aikataulussa.";
    $("liveMeta").textContent = state.lastLiveAt ? `Haettu klo ${fmtTime(state.lastLiveAt.toISOString())}` : "";

    const kpis = $("liveKpis");
    clear(kpis);
    kpis.appendChild(renderKpi("Henkilöjunia", fmtNum(passenger.length), "Kauko- ja lähiliikenne"));
    kpis.appendChild(renderKpi("Tavarajunia", fmtNum(cargo.length), "Aktiiviset kuljetukset"));
    kpis.appendChild(renderKpi("Myöhässä (> 5 min)", fmtNum(delayed.length), fmtPct((delayed.length / Math.max(1, all.length)) * 100)));
    kpis.appendChild(renderKpi("Keskiviive", `${avgDelay.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} min`, "Maksimiviive per juna"));

    // Suosikit
    const favSt = readStorageList(FAV_STATIONS_KEY);
    const favTr = readStorageList(FAV_TRAINS_KEY);
    const favSec = $("liveFavSection");
    if (favSt.length || favTr.length) {
      favSec.hidden = false;
      const stWrap = $("liveFavStations");
      clear(stWrap);
      favSt.forEach((code) => {
        stWrap.appendChild(
          el("button", { class: "chip", type: "button", text: stationLabel(code), on: { click: () => openStationBoard(code) } })
        );
      });
      const trWrap = $("liveFavTrains");
      clear(trWrap);
      favTr.forEach((num) => {
        trWrap.appendChild(
          el("button", { class: "chip", type: "button", text: `Juna ${num}`, on: { click: () => openTrainDetails(num, todayIso()) } })
        );
      });
    } else {
      favSec.hidden = true;
    }

    // Top 10 myöhästymiset
    const top = all
      .map((t) => ({ train: t, delay: maxTrainDelay(t) }))
      .filter((x) => x.delay > 0)
      .sort((a, b) => b.delay - a.delay)
      .slice(0, 10);
    const topEl = $("topDelaysList");
    clear(topEl);
    if (!top.length) {
      topEl.appendChild(el("div", { class: "muted", text: "Ei merkittäviä viiveitä juuri nyt." }));
    } else {
      const maxD = top[0].delay || 1;
      top.forEach((x) => {
        const fill = el("div", { class: `tp-bar-fill ${x.delay > 15 ? "is-late" : x.delay > 5 ? "is-warn" : "is-ok"}` });
        fill.style.setProperty("width", `${Math.max(4, (x.delay / maxD) * 100)}%`);
        topEl.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("button", {
              class: "tp-train-link tp-bar-label",
              type: "button",
              text: trainTitle(x.train),
              on: { click: () => openTrainDetails(x.train.trainNumber, x.train.departureDate) },
            }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: `+${x.delay} min` }),
          ])
        );
      });
    }

    // Matkustajatiedotteet
    const msgWrap = $("messagesList");
    clear(msgWrap);
    $("msgCountLabel").textContent = `${state.messages.length} aktiivista`;
    if (!state.messages.length) {
      msgWrap.appendChild(el("div", { class: "muted", text: "Ei aktiivisia matkustajatiedotteita." }));
    } else {
      state.messages.slice(0, 12).forEach((m) => {
        const text = (m.video && m.video.text && (m.video.text.fi || m.video.text.en)) || (m.audio && m.audio.text && (m.audio.text.fi || m.audio.text.en)) || "";
        if (!text) return;
        const meta = [];
        if (m.trainNumber) meta.push(`Juna ${m.trainNumber}`);
        if (Array.isArray(m.stations) && m.stations.length) meta.push(m.stations.slice(0, 4).join(", "));
        msgWrap.appendChild(
          el("div", { class: "tp-msg-item" }, [
            meta.length ? el("div", { class: "tp-msg-meta", text: meta.join(" · ") }) : null,
            el("div", { text }),
          ])
        );
      });
    }

    renderLiveTable();
  }

  function renderLiveTable() {
    let rows = state.liveTrains.slice();
    if (state.liveCat === "PASSENGER") rows = rows.filter(isPassengerTrain);
    else if (state.liveCat === "CARGO") rows = rows.filter((t) => t.trainCategory === "Cargo");
    else if (state.liveCat === "DELAYED") rows = rows.filter((t) => maxTrainDelay(t) > 5);

    const { key, dir } = state.liveSort;
    const mul = dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (key === "delay") return (maxTrainDelay(a) - maxTrainDelay(b)) * mul;
      if (key === "train") return (a.trainNumber - b.trainNumber) * mul;
      if (key === "category") return String(a.trainCategory).localeCompare(String(b.trainCategory), "fi") * mul;
      if (key === "origin") return trainRouteCodes(a).origin.localeCompare(trainRouteCodes(b).origin, "fi") * mul;
      if (key === "status") return (Number(a.cancelled) - Number(b.cancelled)) * mul;
      return 0;
    });

    const body = $("liveTrainsBody");
    clear(body);
    rows.slice(0, 120).forEach((t) => {
      const r = trainRouteCodes(t);
      const d = maxTrainDelay(t);
      body.appendChild(
        el("tr", { class: t.cancelled ? "is-cancelled" : "" }, [
          el("td", null, el("button", { class: "tp-train-link", type: "button", text: trainTitle(t), on: { click: () => openTrainDetails(t.trainNumber, t.departureDate) } })),
          el("td", { text: CAT_LABELS[t.trainCategory] || t.trainCategory }),
          el("td", { text: `${stationName(r.origin)} → ${stationName(r.dest)}` }),
          el("td", { class: "mono", text: d > 0 ? `+${d} min` : "0 min" }),
          el("td", null, delayBadge(d, t.cancelled)),
        ])
      );
    });
    if (!rows.length) {
      body.appendChild(el("tr", null, el("td", { colspan: "5", class: "muted", text: "Ei junia valitulla suodattimella." })));
    }
  }

  // ---------- 2. ASEMATAULU ----------
  function renderStationFavs() {
    const favs = readStorageList(FAV_STATIONS_KEY);
    const bar = $("stationFavBar");
    const wrap = $("stationFavChips");
    clear(wrap);
    if (!favs.length) {
      bar.hidden = true;
    } else {
      bar.hidden = false;
      favs.forEach((code) => {
        wrap.appendChild(
          el("button", { class: "chip", type: "button", text: stationLabel(code), on: { click: () => openStationBoard(code) } })
        );
      });
    }
    const favBtn = $("stationFavBtn");
    if (state.selectedStation) {
      favBtn.hidden = false;
      const isFav = favs.includes(state.selectedStation.stationShortCode);
      favBtn.textContent = isFav ? "Poista suosikeista" : "Lisää suosikkeihin";
    } else {
      favBtn.hidden = true;
    }
  }

  async function selectStation(st) {
    state.selectedStation = st;
    $("stationSearchInput").value = st.stationName;
    $("stationSuggestions").hidden = true;
    $("stationEmpty").hidden = true;
    $("stationBoards").hidden = false;
    renderStationFavs();
    await refreshStationTrains();
  }

  async function refreshStationTrains() {
    if (!state.selectedStation) return;
    try {
      const data = await apiGet(
        `/live-trains/station/${encodeURIComponent(state.selectedStation.stationShortCode)}?arrived_trains=5&arriving_trains=15&departed_trains=5&departing_trains=15&include_nonstopping=false`
      );
      state.stationTrains = Array.isArray(data) ? data : [];
      renderStationTables();
    } catch (e) {
      $("arrSub").textContent = "Asematietojen haku epäonnistui.";
    }
  }

  function renderStationTables() {
    if (!state.selectedStation) return;
    const code = state.selectedStation.stationShortCode;
    let trains = state.stationTrains;
    if (state.stationCat === "PASSENGER") trains = trains.filter(isPassengerTrain);
    else if (state.stationCat === "CARGO") trains = trains.filter((t) => t.trainCategory === "Cargo");

    const buildRows = (type) => {
      const items = [];
      trains.forEach((t) => {
        const row = (t.timeTableRows || []).find((r) => r.stationShortCode === code && r.type === type);
        if (!row) return;
        const route = trainRouteCodes(t);
        items.push({
          train: t,
          row,
          time: row.liveEstimateTime || row.scheduledTime,
          endpoint: type === "ARRIVAL" ? route.origin : route.dest,
        });
      });
      items.sort((a, b) => String(a.time).localeCompare(String(b.time)));
      return items;
    };

    const arr = buildRows("ARRIVAL");
    const dep = buildRows("DEPARTURE");
    $("arrSub").textContent = `${state.selectedStation.stationName} · ${arr.length} junaa`;
    $("depSub").textContent = `${state.selectedStation.stationName} · ${dep.length} junaa`;

    const fillBody = (bodyId, list) => {
      const body = $(bodyId);
      clear(body);
      if (!list.length) {
        body.appendChild(el("tr", null, el("td", { colspan: "5", class: "muted", text: "Ei junia." })));
        return;
      }
      list.forEach((item) => {
        const delay = item.row.differenceInMinutes || 0;
        body.appendChild(
          el("tr", { class: item.train.cancelled || item.row.cancelled ? "is-cancelled" : "" }, [
            el("td", { class: "mono", text: fmtTime(item.time) }),
            el("td", null, el("button", { class: "tp-train-link", type: "button", text: trainTitle(item.train), on: { click: () => openTrainDetails(item.train.trainNumber, item.train.departureDate) } })),
            el("td", { text: stationName(item.endpoint) }),
            el("td", { class: "mono", text: item.row.commercialTrack || "–" }),
            el("td", null, delayBadge(delay, item.train.cancelled || item.row.cancelled)),
          ])
        );
      });
    };

    fillBody("arrBody", arr);
    fillBody("depBody", dep);
  }

  // ---------- 3. KARTTA (LEAFLET) ----------
  function isSiteDark() {
    const t = document.documentElement.dataset.theme;
    return t === "dark" || (!t && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function syncMapDarkClass() {
    const container = $("mapContainer");
    const darkToggle = $("mapDarkTiles");
    if (!container || !darkToggle) return;
    const isDark = darkToggle.checked;
    container.classList.toggle("is-dark", isDark);
    if (state.map && state.mapLayers) {
      const { baseLight, baseDark } = state.mapLayers;
      if (isDark) {
        if (state.map.hasLayer(baseLight)) state.map.removeLayer(baseLight);
        if (!state.map.hasLayer(baseDark)) baseDark.addTo(state.map);
      } else {
        if (state.map.hasLayer(baseDark)) state.map.removeLayer(baseDark);
        if (!state.map.hasLayer(baseLight)) baseLight.addTo(state.map);
      }
      renderMapMarkers();
    }
  }

  function initMapIfNeeded() {
    if (state.map || typeof window.L === "undefined") return;
    const L = window.L;
    const map = L.map("mapContainer", {
      center: [64.0, 26.0],
      zoom: 6,
      preferCanvas: true,
    });

    const baseLight = L.layerGroup([
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
        attribution: "&copy; Esri",
        maxNativeZoom: 16,
        maxZoom: 18,
        zIndex: 1,
      }),
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
        maxNativeZoom: 16,
        maxZoom: 18,
        zIndex: 2,
      }),
    ]);

    const baseDark = L.layerGroup([
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
        attribution: "&copy; Esri",
        maxNativeZoom: 16,
        maxZoom: 18,
        zIndex: 1,
      }),
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
        maxNativeZoom: 16,
        maxZoom: 18,
        zIndex: 2,
      }),
    ]);

    const rail = L.tileLayer("https://{s}.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenRailwayMap",
      maxZoom: 19,
      opacity: 0.55,
      zIndex: 10,
      referrerPolicy: "strict-origin-when-cross-origin",
    });
    if ($("mapLayerRail").checked) rail.addTo(map);

    const vayla = L.tileLayer.wms("https://avoinapi.vaylapilvi.fi/vaylatiedot/ows", {
      layers: "rataverkko,liikennepaikat",
      format: "image/png",
      transparent: true,
      opacity: 0.7,
      zIndex: 11,
      attribution: "&copy; Väylävirasto",
    });
    if ($("mapLayerVayla").checked) vayla.addTo(map);

    state.map = map;
    state.mapLayers = { baseLight, baseDark, rail, vayla };
    state.mapMarkersLayer = L.layerGroup().addTo(map);

    $("mapDarkTiles").checked = isSiteDark();
    syncMapDarkClass();
  }

  async function refreshMapData() {
    initMapIfNeeded();
    try {
      const [locs, trains] = await Promise.all([
        apiGet("/train-locations/latest"),
        apiGet("/live-trains"),
      ]);
      state.locations = Array.isArray(locs) ? locs : [];
      state.liveTrains = Array.isArray(trains) ? trains : [];
      renderMapMarkers();
    } catch (e) {
      $("mapStats").textContent = "Sijaintitietojen haku epäonnistui.";
    }
  }

  function renderMapMarkers() {
    if (!state.map || !state.mapMarkersLayer || typeof window.L === "undefined") return;
    const L = window.L;
    state.mapMarkersLayer.clearLayers();
    const trainByNum = new Map(state.liveTrains.map((t) => [t.trainNumber, t]));
    const delayedOnly = $("mapDelayedOnly").checked;
    const isDark = $("mapDarkTiles") && $("mapDarkTiles").checked;
    let visible = 0;
    let delayedCount = 0;
    const items = [];

    state.locations.forEach((loc) => {
      const coords = loc.location && loc.location.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) return;
      const t = trainByNum.get(loc.trainNumber);
      const delay = t ? maxTrainDelay(t) : 0;
      const isDelayed = delay > 5;
      if (isDelayed) delayedCount++;
      if (delayedOnly && !isDelayed) return;
      visible++;
      items.push({ loc, coords, t, delay, isDelayed });
    });

    items.sort((a, b) => Number(a.isDelayed) - Number(b.isDelayed));

    items.forEach(({ loc, coords, t, delay, isDelayed }) => {
      const marker = L.circleMarker([coords[1], coords[0]], {
        radius: isDelayed ? 6.5 : 5.5,
        color: isDark ? "#0a0a0a" : "#ffffff",
        weight: 1.5,
        fillColor: isDark ? (isDelayed ? "#fb7185" : "#4ade80") : (isDelayed ? "#be123c" : "#15803d"),
        fillOpacity: 0.92,
      });

      const popupNode = el("div", { class: "tp-popup" }, [
        el("div", { class: "tp-popup-title", text: t ? trainTitle(t) : `Juna ${loc.trainNumber}` }),
        el("div", { text: `Nopeus: ${loc.speed != null ? loc.speed : 0} km/h` }),
        delay > 0 ? el("div", { class: isDelayed ? "tp-popup-late" : "", text: `Viive: +${delay} min` }) : el("div", { text: "Aikataulussa" }),
        t ? el("div", { class: "muted", text: CAT_LABELS[t.trainCategory] || t.trainCategory }) : null,
        el("button", {
          class: "tp-popup-link",
          type: "button",
          text: "Avaa junatiedot",
          on: { click: () => openTrainDetails(loc.trainNumber, loc.departureDate) },
        }),
      ]);
      marker.bindPopup(popupNode);
      state.mapMarkersLayer.addLayer(marker);
    });

    $("mapStats").textContent = `${fmtNum(visible)} junaa kartalla · ${fmtNum(delayedCount)} myöhässä (> 5 min)`;
  }

  // ---------- 4. JUNATIEDOT & TARKENNETTU HAKU ----------
  function renderTrainFavs() {
    const favs = readStorageList(FAV_TRAINS_KEY);
    const bar = $("trainFavBar");
    const wrap = $("trainFavChips");
    clear(wrap);
    if (!favs.length) {
      bar.hidden = true;
    } else {
      bar.hidden = false;
      favs.forEach((num) => {
        wrap.appendChild(
          el("button", { class: "chip", type: "button", text: `Juna ${num}`, on: { click: () => openTrainDetails(num, $("trainDateInput").value || todayIso()) } })
        );
      });
    }
    const btn = $("trainFavBtn");
    if (state.selectedTrain) {
      btn.hidden = false;
      const isFav = favs.includes(state.selectedTrain.trainNumber);
      btn.textContent = isFav ? "Poista suosikeista" : "Lisää suosikkeihin";
    } else {
      btn.hidden = true;
    }
  }

  async function loadTrainDetails(num, dateStr) {
    if (!num || !dateStr) return;
    $("trainResult").hidden = false;
    const head = $("trainHeaderCard");
    clear(head);
    head.appendChild(el("div", { class: "muted", text: `Haetaan junan ${num} tietoja…` }));
    try {
      await loadStations().catch(() => []);
      const [details, comp] = await Promise.all([
        apiGet(`/trains/${encodeURIComponent(dateStr)}/${encodeURIComponent(num)}`),
        apiGet(`/compositions/${encodeURIComponent(dateStr)}/${encodeURIComponent(num)}`).catch(() => null),
      ]);
      const train = Array.isArray(details) ? details[0] : null;
      if (!train) {
        clear(head);
        head.appendChild(el("div", { class: "muted", text: `Junaa ${num} ei löytynyt päivälle ${dateStr}.` }));
        $("trainCompCard").hidden = true;
        clear($("trainRowsBody"));
        return;
      }
      state.selectedTrain = train;
      state.selectedTrainDate = dateStr;
      renderTrainFavs();

      const route = trainRouteCodes(train);
      const delay = maxTrainDelay(train);
      clear(head);
      head.appendChild(
        el("div", { class: "tp-train-head" }, [
          el("div", null, [
            el("div", { class: "eyebrow", text: `${CAT_LABELS[train.trainCategory] || train.trainCategory} · ${train.operatorShortCode || ""} · ${train.departureDate}` }),
            el("h2", { text: `${trainTitle(train)}: ${stationName(route.origin)} → ${stationName(route.dest)}` }),
          ]),
          delayBadge(delay, train.cancelled),
        ])
      );

      // Kalusto
      const compCard = $("trainCompCard");
      const compBody = $("trainCompBody");
      clear(compBody);
      const sections = comp && Array.isArray(comp.journeySections) ? comp.journeySections : [];
      if (sections.length) {
        const sec = sections[0];
        compCard.hidden = false;
        $("trainCompSub").textContent = `Maksiminopeus ${sec.maximumSpeed || "–"} km/h · Pituus ${sec.totalLength || "–"} m`;
        (sec.locomotives || []).forEach((loco) => {
          compBody.appendChild(
            el("div", { class: "tp-wagon" }, [
              el("div", { class: "tp-wagon-type", text: `Veturi ${loco.vehicleNumber || ""}`.trim() }),
              el("div", { class: "tp-wagon-meta", text: `${loco.locomotiveType || "–"} · ${loco.powerType || ""}` }),
            ])
          );
        });
        (sec.wagons || []).forEach((w) => {
          const flags = [];
          if (w.catering) flags.push("Ravintola");
          if (w.pet) flags.push("Lemmikki");
          if (w.disabled) flags.push("Esteetön");
          compBody.appendChild(
            el("div", { class: "tp-wagon" }, [
              el("div", { class: "tp-wagon-type", text: `Vaunu ${w.salesNumber || w.location || "–"}` }),
              el("div", { class: "tp-wagon-meta", text: `${w.wagonType || "–"}${flags.length ? ` · ${flags.join(", ")}` : ""}` }),
            ])
          );
        });
      } else {
        compCard.hidden = true;
      }

      // Aikataulurivit
      const rows = (train.timeTableRows || []).filter((r) => r.trainStopping || r.commercialStop);
      $("trainRowsSub").textContent = `${rows.length} pysähdysriviä`;
      const tbody = $("trainRowsBody");
      clear(tbody);
      rows.forEach((r) => {
        const actual = r.actualTime || r.liveEstimateTime || "";
        tbody.appendChild(
          el("tr", { class: r.cancelled ? "is-cancelled" : "" }, [
            el("td", { text: stationLabel(r.stationShortCode) }),
            el("td", { text: r.type === "ARRIVAL" ? "Saapuminen" : "Lähtö" }),
            el("td", { class: "mono", text: fmtTime(r.scheduledTime) }),
            el("td", { class: "mono", text: actual ? fmtTime(actual) : "–" }),
            el("td", { class: "mono", text: r.commercialTrack || "–" }),
            el("td", null, delayBadge(r.differenceInMinutes || 0, r.cancelled)),
          ])
        );
      });
    } catch (e) {
      clear(head);
      head.appendChild(el("div", { class: "muted", text: "Junan tietojen haku epäonnistui." }));
    }
  }

  function renderAdvancedSearch() {
    const cat = $("advCategory").value;
    const op = $("advOperator").value.trim().toLowerCase();
    const tt = $("advType").value.trim().toLowerCase();
    const minD = Number($("advMinDelay").value) || 0;

    const filtered = state.liveTrains.filter((t) => {
      if (cat && t.trainCategory !== cat) return false;
      if (op && !String(t.operatorShortCode || "").toLowerCase().includes(op)) return false;
      if (tt && !String(t.trainType || "").toLowerCase().includes(tt)) return false;
      if (maxTrainDelay(t) < minD) return false;
      return true;
    });

    $("advCountLabel").textContent = `${filtered.length} junaa vastaa hakuehtoja`;
    const body = $("advBody");
    clear(body);
    filtered.slice(0, 100).forEach((t) => {
      const r = trainRouteCodes(t);
      const d = maxTrainDelay(t);
      body.appendChild(
        el("tr", null, [
          el("td", null, el("button", { class: "tp-train-link", type: "button", text: trainTitle(t), on: { click: () => openTrainDetails(t.trainNumber, t.departureDate) } })),
          el("td", { text: t.operatorShortCode || "–" }),
          el("td", { text: CAT_LABELS[t.trainCategory] || t.trainCategory }),
          el("td", { text: `${stationName(r.origin)} → ${stationName(r.dest)}` }),
          el("td", null, delayBadge(d, t.cancelled)),
        ])
      );
    });
    if (!filtered.length) {
      body.appendChild(el("tr", null, el("td", { colspan: "5", class: "muted", text: "Ei hakua vastaavia junia." })));
    }
  }

  // ---------- 5. KULKUKAAVIO ----------
  function populateGraphSelects() {
    const orig = $("graphOrigin");
    const dest = $("graphDest");
    if (!orig || !dest || orig.options.length > 0) return;
    const passengerStations = state.stations.filter((s) => s.passengerTraffic);
    passengerStations.forEach((s) => {
      const label = `${s.stationName.replace(" asema", "")} (${s.stationShortCode})`;
      orig.appendChild(el("option", { value: s.stationShortCode, text: label }));
      dest.appendChild(el("option", { value: s.stationShortCode, text: label }));
    });
    if (orig.querySelector('option[value="HKI"]')) orig.value = "HKI";
    if (dest.querySelector('option[value="TPE"]')) dest.value = "TPE";
  }

  async function drawGraphicalSchedule() {
    const origin = $("graphOrigin").value;
    const dest = $("graphDest").value;
    const dateStr = $("graphDate").value || todayIso();
    const wantPass = $("graphPassenger").checked;
    const wantCargo = $("graphCargo").checked;
    const box = $("graphCanvas");
    clear(box);
    if (!origin || !dest || origin === dest) {
      $("graphTitle").textContent = "Valitse eri lähtö- ja määräasema";
      return;
    }

    $("graphTitle").textContent = `Haetaan päivän ${dateStr} junia…`;
    $("graphSub").textContent = `${origin} → ${dest}`;
    try {
      const trains = await apiGet(`/trains/${encodeURIComponent(dateStr)}`);
      const matching = trains.filter((t) => {
        if (t.cancelled) return false;
        const isCargo = t.trainCategory === "Cargo";
        if (isCargo && !wantCargo) return false;
        if (!isCargo && !isPassengerTrain(t)) return false;
        if (!isCargo && !wantPass) return false;
        const codes = (t.timeTableRows || []).map((r) => r.stationShortCode);
        const oIdx = codes.indexOf(origin);
        const dIdx = codes.lastIndexOf(dest);
        return oIdx !== -1 && dIdx !== -1 && oIdx < dIdx;
      });

      if (!matching.length) {
        $("graphTitle").textContent = "Ei junia valitulla osuudella";
        box.appendChild(el("div", { class: "tp-empty", text: "Kokeile toista asema- tai luokkavalintaa." }));
        return;
      }

      const longest = matching.reduce((a, b) => ((a.timeTableRows || []).length >= (b.timeTableRows || []).length ? a : b));
      const codes = longest.timeTableRows.map((r) => r.stationShortCode);
      const oIdx = codes.indexOf(origin);
      const dIdx = codes.lastIndexOf(dest);
      const routeStations = [];
      const seen = new Set();
      for (let i = oIdx; i <= dIdx; i++) {
        if (!seen.has(codes[i])) {
          seen.add(codes[i]);
          routeStations.push(codes[i]);
        }
      }

      const base = new Date(`${dateStr}T00:00:00`);
      const padL = 70;
      const padR = 20;
      const padT = 24;
      const padB = 34;
      const w = 1440;
      const h = Math.max(300, Math.min(720, routeStations.length * 16 + padT + padB));
      const innerW = w - padL - padR;
      const innerH = h - padT - padB;
      const xOf = (min) => padL + (min / 1440) * innerW;
      const yOf = (idx) => padT + (idx / Math.max(1, routeStations.length - 1)) * innerH;

      const svg = svgEl("svg", { class: "tp-svg", viewBox: `0 0 ${w} ${h}`, width: w, height: h });

      // Tuntiruudukko
      for (let hr = 0; hr <= 24; hr += 2) {
        const x = xOf(hr * 60);
        svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: x, y1: padT, x2: x, y2: h - padB }));
        svg.appendChild(svgEl("text", { class: "tp-svg-axis", x, y: h - 10, "text-anchor": "middle" }, [document.createTextNode(`${String(hr).padStart(2, "0")}:00`)]));
      }

      // Asemaviivat (harvennettuna jos asemia on paljon)
      const step = Math.max(1, Math.ceil(routeStations.length / 22));
      routeStations.forEach((code, idx) => {
        if (idx % step !== 0 && idx !== routeStations.length - 1) return;
        const y = yOf(idx);
        svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: padL, y1: y, x2: w - padR, y2: y }));
        svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: padL - 8, y: y + 4, "text-anchor": "end" }, [document.createTextNode(code)]));
      });

      const stIdxMap = new Map(routeStations.map((c, i) => [c, i]));
      matching.forEach((t) => {
        const pts = [];
        (t.timeTableRows || []).forEach((r) => {
          const sIdx = stIdxMap.get(r.stationShortCode);
          if (sIdx == null) return;
          const time = r.liveEstimateTime || r.scheduledTime;
          const mins = (new Date(time).getTime() - base.getTime()) / 60000;
          if (mins < 0 || mins > 1440) return;
          pts.push(`${xOf(mins).toFixed(1)},${yOf(sIdx).toFixed(1)}`);
        });
        if (pts.length < 2) return;
        const delay = maxTrainDelay(t);
        const cls = delay > 5 ? "tp-svg-line is-late" : t.trainCategory === "Cargo" ? "tp-svg-line is-cargo" : "tp-svg-line";
        const poly = svgEl("polyline", { class: cls, points: pts.join(" ") });
        poly.addEventListener("mousemove", (ev) => showTooltip(ev, [trainTitle(t), `Viive: +${delay} min`, CAT_LABELS[t.trainCategory] || t.trainCategory]));
        poly.addEventListener("mouseleave", hideTooltip);
        poly.addEventListener("click", () => openTrainDetails(t.trainNumber, t.departureDate));
        svg.appendChild(poly);
      });

      // Nykyhetken viiva jos sama päivä
      if (dateStr === todayIso()) {
        const nowMin = (Date.now() - base.getTime()) / 60000;
        if (nowMin >= 0 && nowMin <= 1440) {
          const nx = xOf(nowMin);
          svg.appendChild(svgEl("line", { class: "tp-svg-now", x1: nx, y1: padT, x2: nx, y2: h - padB }));
        }
      }

      $("graphTitle").textContent = `${origin} → ${dest} (${dateStr})`;
      $("graphSub").textContent = `${matching.length} junaa · ${routeStations.length} liikennepaikkaa`;
      box.appendChild(svg);
    } catch (e) {
      $("graphTitle").textContent = "Kulkukaavion haku epäonnistui";
    }
  }

  // ---------- 6. TILASTOT (data/stats.json) ----------
  async function loadStatsIfNeeded() {
    if (state.statsData || state.statsLoading) return;
    state.statsLoading = true;
    try {
      const res = await fetch("data/stats.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.statsData = data;
      if (data.generatedAt) {
        const dt = new Date(data.generatedAt);
        if (!Number.isNaN(dt.getTime())) {
          state.statsUpdatedAt = dt;
          updateStatusChip();
        }
      }
      populateYearSelects(data.years || []);
      renderStatistics();
    } catch (e) {
      clear($("statsKpis"));
      $("statsKpis").appendChild(el("div", { class: "kpi" }, [el("span", { text: "Virhe" }), el("b", { text: "Ei dataa" }), el("span", { class: "delta", text: "stats.json ei ole saatavilla" })]));
    } finally {
      state.statsLoading = false;
    }
  }

  function populateYearSelects(years) {
    const yf = $("statsYearFrom");
    const yt = $("statsYearTo");
    clear(yf);
    clear(yt);
    yf.appendChild(el("option", { value: "", text: "Kaikki" }));
    yt.appendChild(el("option", { value: "", text: "Kaikki" }));
    years.forEach((y) => {
      yf.appendChild(el("option", { value: String(y), text: String(y) }));
      yt.appendChild(el("option", { value: String(y), text: String(y) }));
    });
  }

  function aggregateFilteredStats() {
    const data = state.statsData;
    const catIdxFilter = state.statsCat ? data.categories.indexOf(state.statsCat) : -1;
    const yFrom = state.statsYearFrom ? Number(state.statsYearFrom) : -Infinity;
    const yTo = state.statsYearTo ? Number(state.statsYearTo) : Infinity;

    const inYear = (yearNum) => yearNum >= yFrom && yearNum <= yTo;

    let totalAll = 0;
    let operated = 0;
    let cancelled = 0;
    let onTime = 0;
    let severe = 0;
    let delaySum = 0;

    const periodMap = new Map();
    const addPeriod = (p, op, ot, ds) => {
      let entry = periodMap.get(p);
      if (!entry) {
        entry = [0, 0, 0];
        periodMap.set(p, entry);
      }
      entry[0] += op;
      entry[1] += ot;
      entry[2] += ds;
    };

    (data.monthly || []).forEach((row) => {
      const yr = Number(String(row[0]).slice(0, 4));
      if (!inYear(yr)) return;
      if (catIdxFilter !== -1 && row[1] !== catIdxFilter) return;
      totalAll += row[2];
      operated += row[3];
      cancelled += row[4];
      onTime += row[5];
      severe += row[6];
      delaySum += row[7];
      if (state.statsRes === "monthly") addPeriod(row[0], row[3], row[5], row[7]);
      else if (state.statsRes === "yearly") addPeriod(String(yr), row[3], row[5], row[7]);
    });

    if (state.statsRes === "weekly") {
      (data.weekly || []).forEach((row) => {
        const yr = Number(String(row[0]).slice(0, 4));
        if (!inYear(yr)) return;
        if (catIdxFilter !== -1 && row[1] !== catIdxFilter) return;
        addPeriod(row[0], row[2], row[3], row[4]);
      });
    }

    const timeline = Array.from(periodMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([period, v]) => ({
        label: period,
        punctuality: v[0] ? Math.round((v[1] / v[0]) * 1000) / 10 : 100,
        avgDelay: v[0] ? Math.round((v[2] / v[0]) * 10) / 10 : 0,
        total: v[0],
      }));

    // Liukuva keskiarvo (3 jaksoa)
    timeline.forEach((pt, idx) => {
      const start = Math.max(0, idx - 2);
      const slice = timeline.slice(start, idx + 1);
      pt.trend = Math.round((slice.reduce((s, x) => s + x.punctuality, 0) / slice.length) * 10) / 10;
    });

    const hourly = Array.from({ length: 24 }, () => [0, 0, 0]);
    const weekdays = Array.from({ length: 7 }, () => [0, 0, 0]);
    const seasonality = Array.from({ length: 12 }, () => [0, 0, 0]);
    const buckets = [0, 0, 0, 0, 0];
    const opsMap = new Map();
    const causeMap = new Map();
    const typeMap = new Map();

    Object.entries(data.byYearCat || {}).forEach(([key, entry]) => {
      const [yrStr, catStr] = key.split("|");
      const yr = Number(yrStr);
      const cIdx = Number(catStr);
      if (!inYear(yr)) return;
      if (catIdxFilter !== -1 && cIdx !== catIdxFilter) return;

      (entry.hourly || []).forEach((v, i) => {
        hourly[i][0] += v[0];
        hourly[i][1] += v[1];
        hourly[i][2] += v[2];
      });
      (entry.weekdays || []).forEach((v, i) => {
        weekdays[i][0] += v[0];
        weekdays[i][1] += v[1];
        weekdays[i][2] += v[2];
      });
      (entry.seasonality || []).forEach((v, i) => {
        seasonality[i][0] += v[0];
        seasonality[i][1] += v[1];
        seasonality[i][2] += v[2];
      });
      (entry.buckets || []).forEach((v, i) => {
        buckets[i] += v;
      });
      (entry.operators || []).forEach(([op, o, ot, ds]) => {
        const cur = opsMap.get(op) || [0, 0, 0];
        cur[0] += o;
        cur[1] += ot;
        cur[2] += ds;
        opsMap.set(op, cur);
      });
      (entry.causes || []).forEach(([code, cnt]) => {
        causeMap.set(code, (causeMap.get(code) || 0) + cnt);
      });
      (entry.trainTypes || []).forEach(([tt, ta, o, c, ot, ds]) => {
        const cur = typeMap.get(tt) || [0, 0, 0, 0, 0];
        cur[0] += ta;
        cur[1] += o;
        cur[2] += c;
        cur[3] += ot;
        cur[4] += ds;
        typeMap.set(tt, cur);
      });
    });

    const operators = Array.from(opsMap.entries())
      .map(([op, v]) => ({
        op,
        total: v[0],
        punctuality: v[0] ? Math.round((v[1] / v[0]) * 1000) / 10 : 100,
        avgDelay: v[0] ? Math.round((v[2] / v[0]) * 10) / 10 : 0,
      }))
      .filter((x) => x.total > 10)
      .sort((a, b) => b.total - a.total);

    const causes = Array.from(causeMap.entries())
      .map(([code, count]) => ({
        code,
        label: (data.causeNames && data.causeNames[code]) || `Koodi ${code}`,
        count,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const trainTypes = Array.from(typeMap.entries())
      .map(([trainType, v]) => ({
        trainType,
        totalAll: v[0],
        total: v[1],
        cancelled: v[2],
        cancellationRate: v[0] ? Math.round((v[2] / v[0]) * 1000) / 10 : 0,
        punctuality: v[1] ? Math.round((v[3] / v[1]) * 1000) / 10 : 100,
        avgDelay: v[1] ? Math.round((v[4] / v[1]) * 10) / 10 : 0,
      }))
      .filter((x) => x.totalAll >= 50)
      .sort((a, b) => b.totalAll - a.totalAll)
      .slice(0, 10);

    return {
      summary: {
        totalAll,
        operated,
        cancelled,
        cancellationRate: totalAll ? Math.round((cancelled / totalAll) * 1000) / 10 : 0,
        punctuality: operated ? Math.round((onTime / operated) * 1000) / 10 : 100,
        avgDelay: operated ? Math.round((delaySum / operated) * 10) / 10 : 0,
        severe,
        severeRate: operated ? Math.round((severe / operated) * 1000) / 10 : 0,
      },
      timeline,
      hourly: hourly.map((v, h) => ({
        label: `${String(h).padStart(2, "0")}`,
        punctuality: v[0] ? Math.round((v[1] / v[0]) * 1000) / 10 : 100,
        avgDelay: v[0] ? Math.round((v[2] / v[0]) * 10) / 10 : 0,
        total: v[0],
      })),
      weekdays: weekdays.map((v, i) => ({
        label: WEEKDAY_LABELS[i],
        punctuality: v[0] ? Math.round((v[1] / v[0]) * 1000) / 10 : 100,
        avgDelay: v[0] ? Math.round((v[2] / v[0]) * 10) / 10 : 0,
        total: v[0],
      })),
      seasonality: seasonality.map((v, i) => ({
        label: MONTH_LABELS[i],
        punctuality: v[0] ? Math.round((v[1] / v[0]) * 1000) / 10 : 100,
        avgDelay: v[0] ? Math.round((v[2] / v[0]) * 10) / 10 : 0,
        total: v[0],
      })),
      buckets,
      operators,
      causes,
      trainTypes,
    };
  }

  function renderTimelineSvg(container, data, showAvgDelay) {
    clear(container);
    if (!data.length) {
      container.appendChild(el("div", { class: "tp-empty", text: "Ei dataa valitulla suodattimella." }));
      return;
    }
    const w = 960;
    const h = 250;
    const padL = 46;
    const padR = showAvgDelay ? 46 : 18;
    const padT = 18;
    const padB = 34;
    const iw = w - padL - padR;
    const ih = h - padT - padB;
    const minP = Math.max(0, Math.floor((Math.min(...data.map((d) => d.punctuality)) - 5) / 5) * 5);
    const maxP = 100;
    const maxD = Math.max(5, Math.ceil(Math.max(...data.map((d) => d.avgDelay))));

    const xOf = (i) => padL + (data.length === 1 ? iw / 2 : (i / (data.length - 1)) * iw);
    const yP = (p) => padT + ((maxP - p) / Math.max(1, maxP - minP)) * ih;
    const yD = (d) => padT + ((maxD - d) / maxD) * ih;

    const svg = svgEl("svg", { class: "tp-svg", viewBox: `0 0 ${w} ${h}` });
    for (let s = 0; s <= 4; s++) {
      const val = minP + ((maxP - minP) * s) / 4;
      const y = yP(val);
      svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: padL, y1: y, x2: w - padR, y2: y }));
      svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: padL - 6, y: y + 4, "text-anchor": "end" }, [document.createTextNode(`${Math.round(val)}%`)]));
    }
    if (showAvgDelay) {
      svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: w - padR + 6, y: padT + 4 }, [document.createTextNode(`${maxD}m`)]));
      svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: w - padR + 6, y: h - padB + 4 }, [document.createTextNode("0m")]));
    }

    const linePts = data.map((d, i) => `${xOf(i).toFixed(1)},${yP(d.punctuality).toFixed(1)}`);
    const trendPts = data.map((d, i) => `${xOf(i).toFixed(1)},${yP(d.trend).toFixed(1)}`);
    const areaPts = [`${xOf(0).toFixed(1)},${(h - padB).toFixed(1)}`, ...linePts, `${xOf(data.length - 1).toFixed(1)},${(h - padB).toFixed(1)}`];

    svg.appendChild(svgEl("polygon", { class: "tp-svg-area", points: areaPts.join(" ") }));
    svg.appendChild(svgEl("polyline", { class: "tp-svg-line", points: linePts.join(" ") }));
    svg.appendChild(svgEl("polyline", { class: "tp-svg-line is-ma", points: trendPts.join(" ") }));
    if (showAvgDelay) {
      const dPts = data.map((d, i) => `${xOf(i).toFixed(1)},${yD(d.avgDelay).toFixed(1)}`);
      svg.appendChild(svgEl("polyline", { class: "tp-svg-line is-warn", points: dPts.join(" ") }));
    }

    const step = Math.max(1, Math.ceil(data.length / 10));
    data.forEach((d, i) => {
      const x = xOf(i);
      if (i % step === 0 || i === data.length - 1) {
        svg.appendChild(svgEl("text", { class: "tp-svg-axis", x, y: h - 10, "text-anchor": "middle" }, [document.createTextNode(d.label)]));
      }
      const hitW = Math.max(8, iw / Math.max(1, data.length));
      const hit = svgEl("rect", { class: "tp-svg-hit", x: x - hitW / 2, y: padT, width: hitW, height: ih });
      hit.addEventListener("mousemove", (ev) =>
        showTooltip(ev, [d.label, `Täsmällisyys: ${fmtPct(d.punctuality)}`, `Keskiviive: ${d.avgDelay} min`, `Junia: ${fmtNum(d.total)}`])
      );
      hit.addEventListener("mouseleave", hideTooltip);
      svg.appendChild(hit);
    });

    container.appendChild(svg);
  }

  function renderBarSvg(container, items) {
    clear(container);
    if (!items.length) {
      container.appendChild(el("div", { class: "tp-empty", text: "Ei dataa." }));
      return;
    }
    const w = 680;
    const h = 210;
    const padL = 40;
    const padR = 12;
    const padT = 16;
    const padB = 30;
    const iw = w - padL - padR;
    const ih = h - padT - padB;
    const minP = Math.max(0, Math.floor((Math.min(...items.map((x) => x.punctuality)) - 8) / 5) * 5);
    const maxP = 100;
    const slotW = iw / items.length;
    const barW = Math.max(6, slotW * 0.66);

    const svg = svgEl("svg", { class: "tp-svg", viewBox: `0 0 ${w} ${h}` });
    for (let s = 0; s <= 4; s++) {
      const val = minP + ((maxP - minP) * s) / 4;
      const y = padT + ((maxP - val) / Math.max(1, maxP - minP)) * ih;
      svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: padL, y1: y, x2: w - padR, y2: y }));
      svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: padL - 6, y: y + 4, "text-anchor": "end" }, [document.createTextNode(`${Math.round(val)}%`)]));
    }

    items.forEach((d, i) => {
      const cx = padL + i * slotW + slotW / 2;
      const y = padT + ((maxP - d.punctuality) / Math.max(1, maxP - minP)) * ih;
      const bh = Math.max(2, h - padB - y);
      const cls = d.punctuality < 80 ? "tp-svg-bar is-late" : d.punctuality < 90 ? "tp-svg-bar is-warn" : "tp-svg-bar";
      const rect = svgEl("rect", { class: cls, x: cx - barW / 2, y, width: barW, height: bh, rx: 3 });
      rect.addEventListener("mousemove", (ev) =>
        showTooltip(ev, [d.label, `Täsmällisyys: ${fmtPct(d.punctuality)}`, `Keskiviive: ${d.avgDelay} min`, `Junia: ${fmtNum(d.total)}`])
      );
      rect.addEventListener("mouseleave", hideTooltip);
      svg.appendChild(rect);
      if (items.length <= 12 || i % 2 === 0) {
        svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: cx, y: h - 10, "text-anchor": "middle" }, [document.createTextNode(d.label)]));
      }
    });
    container.appendChild(svg);
  }

  function renderStatistics() {
    if (!state.statsData) return;
    const agg = aggregateFilteredStats();
    const s = agg.summary;

    const kpis = $("statsKpis");
    clear(kpis);
    kpis.appendChild(renderKpi("Täsmällisyys", fmtPct(s.punctuality), "Enintään 5 min myöhässä"));
    kpis.appendChild(renderKpi("Keskiviive", `${s.avgDelay.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} min`, "Ajetut junat"));
    kpis.appendChild(renderKpi("Junia yhteensä", fmtNum(s.operated), `Kaikki: ${fmtNum(s.totalAll)}`));
    kpis.appendChild(renderKpi("Perutut junat", fmtPct(s.cancellationRate), `${fmtNum(s.cancelled)} kpl`));
    kpis.appendChild(renderKpi("Vakavat viiveet", fmtPct(s.severeRate), `> 30 min: ${fmtNum(s.severe)} kpl`));

    const sub = state.statsData.latestDate ? `Data päivitetty asti ${state.statsData.latestDate}` : "";
    $("statsTimelineSub").textContent = sub ? `Osuus junista enintään 5 min myöhässä · ${sub}` : "Osuus junista enintään 5 min myöhässä";

    renderTimelineSvg($("chartTimeline"), agg.timeline, state.statsShowAvgDelay);
    renderBarSvg($("chartHourly"), agg.hourly);
    renderBarSvg($("chartWeekdays"), agg.weekdays);
    renderBarSvg($("chartSeasonality"), agg.seasonality);

    // Viiveiden vakavuusjakauma
    const bWrap = $("chartBuckets");
    clear(bWrap);
    const totalB = agg.buckets.reduce((a, b) => a + b, 0) || 1;
    BUCKET_META.forEach((meta, i) => {
      const pct = (agg.buckets[i] / totalB) * 100;
      const fill = el("div", { class: `tp-bar-fill ${meta.cls}` });
      fill.style.setProperty("width", `${Math.max(0.5, pct)}%`);
      bWrap.appendChild(
        el("div", { class: "tp-bar-row" }, [
          el("span", { class: "tp-bar-label", text: meta.label }),
          el("div", { class: "tp-bar-track" }, fill),
          el("span", { class: "tp-bar-val", text: `${fmtPct(pct)} (${fmtNum(agg.buckets[i])})` }),
        ])
      );
    });

    // Junatyypit
    const tWrap = $("chartTypes");
    clear(tWrap);
    const table = el("table", { class: "tp-table" }, [
      el("thead", null, el("tr", null, [
        el("th", { text: "Tyyppi" }),
        el("th", { text: "Täsmällisyys" }),
        el("th", { text: "Keskiviive" }),
        el("th", { text: "Perutut" }),
        el("th", { text: "Junia" }),
      ])),
      el("tbody", null, agg.trainTypes.map((r) =>
        el("tr", null, [
          el("td", { class: "mono", text: r.trainType }),
          el("td", { class: "mono", text: fmtPct(r.punctuality) }),
          el("td", { class: "mono", text: `${r.avgDelay} min` }),
          el("td", { class: "mono", text: fmtPct(r.cancellationRate) }),
          el("td", { class: "mono", text: fmtNum(r.total) }),
        ])
      )),
    ]);
    tWrap.appendChild(table);

    // Operaattorit
    const oWrap = $("chartOperators");
    clear(oWrap);
    agg.operators.slice(0, 8).forEach((op) => {
      const fill = el("div", { class: `tp-bar-fill ${op.punctuality < 80 ? "is-late" : op.punctuality < 90 ? "is-warn" : "is-ok"}` });
      fill.style.setProperty("width", `${op.punctuality}%`);
      oWrap.appendChild(
        el("div", { class: "tp-bar-row" }, [
          el("span", { class: "tp-bar-label mono", text: op.op.toUpperCase() }),
          el("div", { class: "tp-bar-track" }, fill),
          el("span", { class: "tp-bar-val", text: `${fmtPct(op.punctuality)} (${fmtNum(op.total)})` }),
        ])
      );
    });

    // Syyt
    const cWrap = $("chartCauses");
    clear(cWrap);
    const maxC = (agg.causes[0] && agg.causes[0].count) || 1;
    agg.causes.forEach((c) => {
      const fill = el("div", { class: "tp-bar-fill is-warn" });
      fill.style.setProperty("width", `${Math.max(2, (c.count / maxC) * 100)}%`);
      cWrap.appendChild(
        el("div", { class: "tp-bar-row" }, [
          el("span", { class: "tp-bar-label", text: c.label }),
          el("div", { class: "tp-bar-track" }, fill),
          el("span", { class: "tp-bar-val", text: fmtNum(c.count) }),
        ])
      );
    });
  }

  // ---------- AJASTIMET & TAPAHTUMAT ----------
  function stopAllTimers() {
    Object.keys(state.timers).forEach((k) => {
      if (state.timers[k]) {
        clearInterval(state.timers[k]);
        state.timers[k] = null;
      }
    });
  }

  function startTabTimers(tab) {
    stopAllTimers();
    if (document.hidden) return;
    if (tab === "tilanne") {
      refreshLiveDashboard();
      state.timers.live = setInterval(refreshLiveDashboard, 15000);
    } else if (tab === "asemat") {
      loadStations().catch(() => []);
      renderStationFavs();
      if (state.selectedStation) refreshStationTrains();
      state.timers.station = setInterval(refreshStationTrains, 30000);
    } else if (tab === "kartta") {
      setTimeout(() => {
        initMapIfNeeded();
        if (state.map) state.map.invalidateSize();
        refreshMapData();
      }, 30);
      state.timers.map = setInterval(refreshMapData, 10000);
    } else if (tab === "junat") {
      loadStations().catch(() => []);
      renderTrainFavs();
      if (!state.liveTrains.length) refreshLiveDashboard();
      else renderAdvancedSearch();
    } else if (tab === "kaavio") {
      loadStations().catch(() => []);
    } else if (tab === "tilastot") {
      loadStatsIfNeeded();
    }
  }

  function bindEvents() {
    $("liveRefreshBtn").addEventListener("click", refreshLiveDashboard);

    document.querySelectorAll("#liveCatFilter .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.liveCat = btn.dataset.liveCat;
        document.querySelectorAll("#liveCatFilter .chip").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        renderLiveTable();
      });
    });

    document.querySelectorAll("#liveTrainsTable .tp-sort").forEach((btn) => {
      btn.addEventListener("click", () => {
        const key = btn.dataset.sort;
        if (state.liveSort.key === key) state.liveSort.dir = state.liveSort.dir === "asc" ? "desc" : "asc";
        else state.liveSort = { key, dir: key === "delay" ? "desc" : "asc" };
        renderLiveTable();
      });
    });

    // Asemahaku
    const searchInput = $("stationSearchInput");
    const sugBox = $("stationSuggestions");
    searchInput.addEventListener("input", () => {
      const q = searchInput.value.trim().toLowerCase();
      clear(sugBox);
      if (q.length < 2) {
        sugBox.hidden = true;
        return;
      }
      const matches = state.stations
        .filter((s) => s.stationName.toLowerCase().includes(q) || s.stationShortCode.toLowerCase().includes(q))
        .slice(0, 12);
      if (!matches.length) {
        sugBox.hidden = true;
        return;
      }
      matches.forEach((s) => {
        sugBox.appendChild(
          el("button", {
            class: "tp-suggestion",
            type: "button",
            on: { click: () => selectStation(s) },
          }, [
            el("span", { text: s.stationName }),
            el("span", { class: "muted mono", text: s.stationShortCode }),
          ])
        );
      });
      sugBox.hidden = false;
    });

    document.querySelectorAll("#stationCatFilter .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.stationCat = btn.dataset.stCat;
        document.querySelectorAll("#stationCatFilter .chip").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        renderStationTables();
      });
    });

    $("stationFavBtn").addEventListener("click", () => {
      if (!state.selectedStation) return;
      const code = state.selectedStation.stationShortCode;
      const favs = readStorageList(FAV_STATIONS_KEY);
      const next = favs.includes(code) ? favs.filter((x) => x !== code) : [...favs, code];
      writeStorageList(FAV_STATIONS_KEY, next);
      renderStationFavs();
    });

    // Kartta
    $("mapDelayedOnly").addEventListener("change", renderMapMarkers);
    $("mapRefreshBtn").addEventListener("click", refreshMapData);
    $("mapDarkTiles").addEventListener("change", syncMapDarkClass);
    const syncMapWithSiteTheme = () => {
      if (!state.map) return;
      $("mapDarkTiles").checked = isSiteDark();
      syncMapDarkClass();
    };
    new MutationObserver(syncMapWithSiteTheme).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", syncMapWithSiteTheme);
    $("mapLayerRail").addEventListener("change", (e) => {
      if (!state.mapLayers) return;
      if (e.target.checked) state.mapLayers.rail.addTo(state.map);
      else state.map.removeLayer(state.mapLayers.rail);
    });
    $("mapLayerVayla").addEventListener("change", (e) => {
      if (!state.mapLayers) return;
      if (e.target.checked) state.mapLayers.vayla.addTo(state.map);
      else state.map.removeLayer(state.mapLayers.vayla);
    });

    // Junatiedot
    $("trainDateInput").value = todayIso();
    $("trainLoadBtn").addEventListener("click", () => {
      const n = Number($("trainNumInput").value);
      const d = $("trainDateInput").value || todayIso();
      if (n > 0) loadTrainDetails(n, d);
    });
    $("trainFavBtn").addEventListener("click", () => {
      if (!state.selectedTrain) return;
      const num = state.selectedTrain.trainNumber;
      const favs = readStorageList(FAV_TRAINS_KEY);
      const next = favs.includes(num) ? favs.filter((x) => x !== num) : [...favs, num];
      writeStorageList(FAV_TRAINS_KEY, next);
      renderTrainFavs();
    });
    $("advSearchBtn").addEventListener("click", renderAdvancedSearch);

    // Kulkukaavio
    $("graphDate").value = todayIso();
    $("graphDrawBtn").addEventListener("click", drawGraphicalSchedule);

    // Tilastot
    document.querySelectorAll("#statsCatChips .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.statsCat = btn.dataset.stCat;
        document.querySelectorAll("#statsCatChips .chip").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        renderStatistics();
      });
    });
    $("statsYearFrom").addEventListener("change", (e) => {
      state.statsYearFrom = e.target.value;
      renderStatistics();
    });
    $("statsYearTo").addEventListener("change", (e) => {
      state.statsYearTo = e.target.value;
      renderStatistics();
    });
    $("statsRes").addEventListener("change", (e) => {
      state.statsRes = e.target.value;
      renderStatistics();
    });
    $("statsShowAvgDelay").addEventListener("change", (e) => {
      state.statsShowAvgDelay = e.target.checked;
      renderStatistics();
    });
    document.querySelectorAll("[data-expand]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const card = btn.closest("[data-card]");
        if (!card) return;
        const exp = card.classList.toggle("is-expanded");
        btn.textContent = exp ? "Pienennä" : "Laajenna";
      });
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stopAllTimers();
      else startTabTimers(state.activeTab);
    });
  }

  window.PulseUI.initTheme();
  bindEvents();

  // Hae status.json alustavasti yläkulman päivitysaikaan
  fetch("data/status.json", { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : null))
    .then((st) => {
      if (st && st.updatedAt) {
        const dt = new Date(st.updatedAt);
        if (!Number.isNaN(dt.getTime())) {
          state.statsUpdatedAt = dt;
          updateStatusChip();
        }
      }
    })
    .catch(() => {});

  const tabsApi = window.PulseUI.initTabs({
    tabs: TABS,
    storageKey: TAB_KEY,
    defaultTab: "tilanne",
    onShow: (t) => {
      state.activeTab = t;
      startTabTimers(t);
    },
  });
  tabsApi.showTab(tabsApi.initialTab());
})();
