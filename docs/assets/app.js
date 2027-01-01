(function () {
  "use strict";

  const API_BASE = "https://rata.digitraffic.fi/api/v1";
  const DIGITRAFFIC_USER = "B4tmanAI/TrainPulse 1.0";
  const TABS = ["tilanne", "asemat", "kartta", "verkko", "junat", "kaavio", "tilastot"];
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
  const DEFAULT_CAUSE_NAMES = {
    335611978: "Etuajassakulku",
    352389194: "Liikenteenhoito",
    453052490: "Matkustajapalvelu",
    402720842: "Rata (ratarakenne)",
    369166410: "Liikenteenhoitojärjestelmät",
    419498058: "Ratatyö",
    268503114: "Junan muodostaminen",
    469829706: "Muut syyt",
    285280330: "Kalusto",
    318834762: "Aikataulu ja liikennöinti",
    251725898: "Henkilökunta",
    302057546: "Vetokalusto",
    385943626: "Sähkörata",
    436275274: "Onnettomuus",
    486606922: "Rataliikennekeskusilmoitukset",
  };
  const WEEKDAY_LABELS = ["Ma", "Ti", "Ke", "To", "Pe", "La", "Su"];
  const MONTH_LABELS = ["Tammi", "Helmi", "Maalis", "Huhti", "Touko", "Kesä", "Heinä", "Elo", "Syys", "Loka", "Marras", "Joulu"];
  const BUCKET_META = [
    { label: "Aikataulussa (≤ 5 min)", cls: "is-ok" },
    { label: "Pieni viive (6–15 min)", cls: "is-cargo" },
    { label: "Kohtalainen (16–30 min)", cls: "is-warn" },
    { label: "Merkittävä (31–60 min)", cls: "is-late" },
    { label: "Vakava (> 60 min)", cls: "is-severe" },
  ];

  const SVG_NS = "http://www.w3.org/2000/svg";
  const $ = (id) => document.getElementById(id);

  const state = {
    activeTab: "tilanne",
    stations: [],
    stationMap: new Map(),
    causeMap: new Map(Object.entries(DEFAULT_CAUSE_NAMES)),
    detailedCauseMap: new Map(),
    causesLoaded: false,
    liveTrains: [],
    messages: [],
    locations: [],
    prevLocations: new Map(),
    lastLiveAt: null,
    statsUpdatedAt: null,
    liveCat: "PASSENGER",
    liveSearch: "",
    liveSort: { key: "delay", dir: "desc" },
    stationCat: "ALL",
    selectedStation: null,
    stationTrains: [],
    suggestionIdx: -1,
    selectedTrain: null,
    selectedTrainDate: todayIso(),
    map: null,
    mapLayers: null,
    mapMarkersLayer: null,
    mapMarkers: new Map(),
    followTrainNum: null,
    statsData: null,
    statsLoading: false,
    statsCat: "",
    statsYearFrom: "",
    statsYearTo: "",
    statsRes: "monthly",
    statsShowAvgDelay: false,
    statsShowCancel: false,
    yoyMetric: "punctuality",
    lastExportRows: [],
    networkData: null,
    networkLoading: false,
    netCat: "Cargo",
    netYear: "",
    netHeatMode: "total",
    netEdgeMode: "volume",
    netShowOd: true,
    netSelectedStationIdx: null,
    netMap: null,
    netMapLayers: null,
    netEdgesLayer: null,
    netHeatLayer: null,
    netOdLayer: null,
    netNodesLayer: null,
    netAggCache: null,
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

  function shiftDateIso(dateStr, deltaDays) {
    const d = new Date(`${dateStr || todayIso()}T12:00:00`);
    if (Number.isNaN(d.getTime())) return todayIso();
    d.setDate(d.getDate() + deltaDays);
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

  function currentTrainDelay(t) {
    const rows = t && t.timeTableRows ? t.timeTableRows : [];
    if (!rows.length) return 0;
    let lastActual = null;
    let firstEstimate = null;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (typeof r.differenceInMinutes !== "number") continue;
      if (r.actualTime) lastActual = r.differenceInMinutes;
      else if (firstEstimate === null && r.liveEstimateTime) firstEstimate = r.differenceInMinutes;
    }
    if (lastActual !== null) return Math.max(0, lastActual);
    if (firstEstimate !== null) return Math.max(0, firstEstimate);
    return maxTrainDelay(t);
  }

  function nextStationRow(t) {
    const rows = t && t.timeTableRows ? t.timeTableRows : [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.actualTime && !r.cancelled && r.stationShortCode) return r;
    }
    return null;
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

  function isCargoTrain(t) {
    return Boolean(t && t.trainCategory === "Cargo");
  }

  function delaySeverityClass(delay, isCargo) {
    if (delay > 30) return "is-severe";
    if (delay > 15) return "is-late";
    if (delay > 5) return "is-warn";
    return isCargo ? "is-cargo" : "is-ok";
  }

  function delayBadge(delay, cancelled) {
    if (cancelled) return el("span", { class: "tp-badge is-severe", text: "Peruttu" });
    if (delay > 30) return el("span", { class: "tp-badge is-severe", text: `+${delay} min` });
    if (delay > 15) return el("span", { class: "tp-badge is-late", text: `+${delay} min` });
    if (delay > 5) return el("span", { class: "tp-badge is-warn", text: `+${delay} min` });
    if (delay > 0) return el("span", { class: "tp-badge", text: `+${delay} min` });
    return el("span", { class: "tp-badge is-ok", text: "Aikataulussa" });
  }

  function formatRowCauses(row) {
    const causes = row && Array.isArray(row.causes) ? row.causes : [];
    if (!causes.length) return "";
    const labels = [];
    const seen = new Set();
    for (const c of causes) {
      if (!c || typeof c !== "object") continue;
      const detId = c.detailedCategoryCodeId != null ? String(c.detailedCategoryCodeId) : "";
      const catId = c.categoryCodeId != null ? String(c.categoryCodeId) : "";
      const det = detId ? state.detailedCauseMap.get(detId) : "";
      const cat = catId ? state.causeMap.get(catId) : "";
      const text = det || cat || (c.categoryCode ? String(c.categoryCode) : "");
      if (text && !seen.has(text)) {
        seen.add(text);
        labels.push(text);
      }
    }
    return labels.join(", ");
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
    const res = await fetch(`${API_BASE}${path}`, {
      cache: "no-store",
      headers: { "Digitraffic-User": DIGITRAFFIC_USER },
    });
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

  async function loadCauseMetadata() {
    if (state.causesLoaded) return;
    state.causesLoaded = true;
    try {
      const [cats, details] = await Promise.all([
        apiGet("/metadata/cause-category-codes").catch(() => []),
        apiGet("/metadata/detailed-cause-category-codes").catch(() => []),
      ]);
      if (Array.isArray(cats)) {
        cats.forEach((c) => {
          if (c && c.id != null && c.categoryName) {
            state.causeMap.set(String(c.id), String(c.categoryName));
          }
        });
      }
      if (Array.isArray(details)) {
        details.forEach((d) => {
          if (d && d.id != null && d.detailedCategoryName) {
            state.detailedCauseMap.set(String(d.id), String(d.detailedCategoryName));
          }
        });
      }
    } catch (e) {}
  }

  async function ensureStatsData() {
    if (state.statsData) return state.statsData;
    if (state.statsLoading) return null;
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
      if (data.causeNames) {
        Object.entries(data.causeNames).forEach(([k, v]) => {
          if (!state.causeMap.has(k)) state.causeMap.set(k, v);
        });
      }
      populateYearSelects(data.years || []);
      return data;
    } catch (e) {
      return null;
    } finally {
      state.statsLoading = false;
    }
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

  function openTrainOnMap(trainNumber) {
    state.followTrainNum = Number(trainNumber);
    tabsApi.goTab("kartta");
    setTimeout(() => {
      initMapIfNeeded();
      if (state.map) state.map.invalidateSize();
      refreshMapData();
    }, 50);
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
      if (!state.statsData) {
        ensureStatsData().then(() => {
          if (state.activeTab === "tilanne") renderLiveNormCompare();
        });
      }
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

  function renderLiveNormCompare() {
    const box = $("liveNormCompare");
    if (!box) return;
    const data = state.statsData;
    const all = state.liveTrains.filter((t) => !t.cancelled);
    if (!data || !data.byYearCat || !all.length) {
      box.hidden = true;
      return;
    }
    const now = new Date();
    const wd = (now.getDay() + 6) % 7; // Ma=0..Su=6
    const hr = now.getHours();
    let histOp = 0;
    let histOt = 0;
    Object.values(data.byYearCat).forEach((entry) => {
      if (entry.weekdayHourly && entry.weekdayHourly[wd] && entry.weekdayHourly[wd][hr]) {
        const slot = entry.weekdayHourly[wd][hr];
        histOp += slot[0] || 0;
        histOt += slot[1] || 0;
      }
    });
    if (histOp < 50) {
      box.hidden = true;
      return;
    }
    const histPct = (histOt / histOp) * 100;
    const liveOnTime = all.filter((t) => currentTrainDelay(t) <= 5).length;
    const livePct = (liveOnTime / all.length) * 100;
    const diff = livePct - histPct;
    const sign = diff >= 0 ? "+" : "";
    box.className = `tp-norm-compare ${diff >= -1 ? "is-good" : "is-bad"}`;
    clear(box);
    box.appendChild(el("span", { class: "muted", text: `Normaali ${WEEKDAY_LABELS[wd]} klo ${String(hr).padStart(2, "0")}:` }));
    box.appendChild(el("strong", { class: "mono", text: fmtPct(histPct) }));
    box.appendChild(el("span", { text: `· Nyt: ${fmtPct(livePct)} (${sign}${diff.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} %-yks.)` }));
    box.hidden = false;
  }

  function renderLiveDashboard() {
    const all = state.liveTrains;
    const active = all.filter((t) => !t.cancelled);
    const passenger = active.filter(isPassengerTrain);
    const cargo = active.filter(isCargoTrain);
    const delayed = active.filter((t) => currentTrainDelay(t) > 5);
    const avgDelay = active.length > 0 ? active.reduce((s, t) => s + currentTrainDelay(t), 0) / active.length : 0;

    $("liveTitle").textContent = `${fmtNum(active.length)} junaa liikkeessä`;
    $("liveText").textContent =
      delayed.length > 0
        ? `${fmtNum(delayed.length)} junaa on juuri nyt yli 5 minuuttia myöhässä (${fmtPct((delayed.length / Math.max(1, active.length)) * 100)} ajettavista).`
        : "Kaikki matkalla olevat junat kulkevat aikataulussa.";
    $("liveMeta").textContent = state.lastLiveAt ? `Haettu klo ${fmtTime(state.lastLiveAt.toISOString())}` : "";

    const kpis = $("liveKpis");
    clear(kpis);
    kpis.appendChild(renderKpi("Henkilöjunia", fmtNum(passenger.length), "Kauko- ja lähiliikenne"));
    kpis.appendChild(renderKpi("Tavarajunia", fmtNum(cargo.length), "Aktiiviset kuljetukset"));
    kpis.appendChild(renderKpi("Myöhässä (> 5 min)", fmtNum(delayed.length), fmtPct((delayed.length / Math.max(1, active.length)) * 100)));
    kpis.appendChild(renderKpi("Keskiviive nyt", `${avgDelay.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} min`, "Nykyhetken viive per juna"));

    renderLiveNormCompare();

    // Suosikit
    const favSt = readStorageList(FAV_STATIONS_KEY);
    const favTr = readStorageList(FAV_TRAINS_KEY);
    const favSec = $("liveFavSection");
    if (favSt.length || favTr.length) {
      favSec.hidden = false;
      const stWrap = $("liveFavStations");
      clear(stWrap);
      favSt.forEach((code) => {
        stWrap.appendChild(el("button", { class: "chip", type: "button", text: stationLabel(code), on: { click: () => openStationBoard(code) } }));
      });
      const trWrap = $("liveFavTrains");
      clear(trWrap);
      favTr.forEach((num) => {
        trWrap.appendChild(el("button", { class: "chip", type: "button", text: `Juna ${num}`, on: { click: () => openTrainDetails(num, todayIso()) } }));
      });
    } else {
      favSec.hidden = true;
    }

    // Top 10 myöhästymiset juuri nyt (nykyhetken viive)
    const top = active
      .map((t) => ({ train: t, delay: currentTrainDelay(t), maxD: maxTrainDelay(t) }))
      .filter((x) => x.delay > 0)
      .sort((a, b) => b.delay - a.delay)
      .slice(0, 10);
    const topEl = $("topDelaysList");
    clear(topEl);
    if (!top.length) {
      topEl.appendChild(el("div", { class: "muted", text: "Ei merkittäviä viiveitä juuri nyt." }));
    } else {
      const maxVal = top[0].delay || 1;
      top.forEach((x) => {
        const cls = x.delay > 30 ? "is-severe" : x.delay > 15 ? "is-late" : x.delay > 5 ? "is-warn" : "is-ok";
        const fill = el("div", { class: `tp-bar-fill ${cls}` });
        fill.style.setProperty("width", `${Math.max(4, (x.delay / maxVal) * 100)}%`);
        const valText = x.maxD > x.delay ? `+${x.delay} min (huippu +${x.maxD})` : `+${x.delay} min`;
        topEl.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("button", {
              class: "tp-train-link tp-bar-label",
              type: "button",
              text: trainTitle(x.train),
              on: { click: () => openTrainDetails(x.train.trainNumber, x.train.departureDate) },
            }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: valText }),
          ])
        );
      });
    }

    // Matkustajatiedotteet (asemien nimillä)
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
        if (Array.isArray(m.stations) && m.stations.length) {
          meta.push(m.stations.slice(0, 4).map(stationName).join(", "));
        }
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
    if (state.liveCat === "PASSENGER") rows = rows.filter((t) => !t.cancelled && isPassengerTrain(t));
    else if (state.liveCat === "CARGO") rows = rows.filter((t) => !t.cancelled && isCargoTrain(t));
    else if (state.liveCat === "DELAYED") rows = rows.filter((t) => !t.cancelled && currentTrainDelay(t) > 5);
    else if (state.liveCat === "CANCELLED") rows = rows.filter((t) => t.cancelled);

    const q = state.liveSearch.trim().toLowerCase();
    if (q) {
      rows = rows.filter((t) => {
        const r = trainRouteCodes(t);
        const hay = [
          trainTitle(t),
          String(t.trainNumber),
          stationName(r.origin),
          stationName(r.dest),
          r.origin,
          r.dest,
        ]
          .join(" ")
          .toLowerCase();
        return hay.includes(q);
      });
    }

    const { key, dir } = state.liveSort;
    const mul = dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (key === "delay") return (currentTrainDelay(a) - currentTrainDelay(b)) * mul;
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
      const d = currentTrainDelay(t);
      const maxD = maxTrainDelay(t);
      const delayText = t.cancelled ? "–" : maxD > d ? `+${d} min (max +${maxD})` : d > 0 ? `+${d} min` : "0 min";
      body.appendChild(
        el("tr", { class: t.cancelled ? "is-cancelled" : "" }, [
          el("td", null, el("button", { class: "tp-train-link", type: "button", text: trainTitle(t), on: { click: () => openTrainDetails(t.trainNumber, t.departureDate) } })),
          el("td", { text: CAT_LABELS[t.trainCategory] || t.trainCategory }),
          el("td", { text: `${stationName(r.origin)} → ${stationName(r.dest)}` }),
          el("td", { class: "mono", text: delayText }),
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
    state.suggestionIdx = -1;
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
      await loadCauseMetadata();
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
    else if (state.stationCat === "CARGO") trains = trains.filter(isCargoTrain);

    const buildRows = (type) => {
      const items = [];
      trains.forEach((t) => {
        const matched = (t.timeTableRows || []).filter((r) => r.stationShortCode === code && r.type === type);
        const route = trainRouteCodes(t);
        matched.forEach((row) => {
          items.push({
            train: t,
            row,
            time: row.liveEstimateTime || row.scheduledTime,
            endpoint: type === "ARRIVAL" ? route.origin : route.dest,
          });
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
        const r = item.row;
        const delay = r.differenceInMinutes || 0;
        const causeText = formatRowCauses(r);
        const est = r.liveEstimateTime || r.actualTime;
        const schedStr = fmtTime(r.scheduledTime);
        const estStr = est ? fmtTime(est) : "";
        const timeCell = el("td", { class: "mono" });
        if (delay > 0 && estStr && estStr !== schedStr) {
          timeCell.appendChild(el("span", { class: "tp-time-orig", text: schedStr }));
          timeCell.appendChild(el("span", { class: "tp-time-est", text: estStr }));
        } else {
          timeCell.textContent = estStr || schedStr;
        }
        const badge = delayBadge(delay, item.train.cancelled || r.cancelled);
        if (causeText) badge.setAttribute("title", causeText);

        body.appendChild(
          el("tr", { class: item.train.cancelled || r.cancelled ? "is-cancelled" : "" }, [
            timeCell,
            el("td", null, el("button", { class: "tp-train-link", type: "button", text: trainTitle(item.train), on: { click: () => openTrainDetails(item.train.trainNumber, item.train.departureDate) } })),
            el("td", { text: stationName(item.endpoint) }),
            el("td", { class: "mono", text: r.commercialTrack || "–" }),
            el("td", null, badge),
          ])
        );
      });
    };

    fillBody("arrBody", arr);
    fillBody("depBody", dep);
  }

  // ---------- 3. KARTTA (LEAFLET + SUUNTAAVAT JUNASYMBOLIT) ----------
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

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function bearingDeg(lat1, lon1, lat2, lon2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const toDeg = (r) => (r * 180) / Math.PI;
    const phi1 = toRad(lat1);
    const phi2 = toRad(lat2);
    const dLam = toRad(lon2 - lon1);
    const y = Math.sin(dLam) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLam);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  function computeTrainBearing(loc, train, lat, lon) {
    const prev = state.prevLocations.get(loc.trainNumber);
    if (prev && haversineMeters(prev.lat, prev.lon, lat, lon) > 20) {
      return bearingDeg(prev.lat, prev.lon, lat, lon);
    }
    const nextRow = nextStationRow(train);
    if (nextRow) {
      const st = state.stationMap.get(nextRow.stationShortCode);
      if (st && typeof st.latitude === "number" && typeof st.longitude === "number") {
        if (haversineMeters(lat, lon, st.latitude, st.longitude) > 50) {
          return bearingDeg(lat, lon, st.latitude, st.longitude);
        }
      }
    }
    if (prev && typeof prev.bearing === "number") return prev.bearing;
    return null;
  }

  function createTrainMarkerNode(delay, bearing, isCargo, isFollowed) {
    const cls = delaySeverityClass(delay, isCargo);
    const wrap = el("div", { class: `tp-map-marker${isFollowed ? " is-followed" : ""}` });
    const svg = svgEl("svg", { class: "tp-map-svg", viewBox: "0 0 32 32", "aria-hidden": "true" });

    if (isFollowed) {
      svg.appendChild(svgEl("circle", { class: "tp-map-follow-ring", cx: "16", cy: "16", r: "14.5" }));
    }
    if (delay > 30) {
      svg.appendChild(svgEl("circle", { class: "tp-map-severe-ring", cx: "16", cy: "16", r: "12.5" }));
    }

    if (bearing !== null && Number.isFinite(bearing)) {
      const g = svgEl("g", { transform: `rotate(${Math.round(bearing)} 16 16)` });
      if (isCargo) {
        // Tavarajuna: kulmikas runko + suuntakärki
        g.appendChild(svgEl("path", { class: `tp-map-shape ${cls}`, d: "M16 2 L24 11 L23 25 L9 25 L8 11 Z" }));
        g.appendChild(svgEl("rect", { class: "tp-map-core", x: "13", y: "14", width: "6", height: "6", rx: "1" }));
      } else {
        // Matkustajajuna: pyöreä runko + terävä etukärki
        g.appendChild(svgEl("path", { class: `tp-map-shape ${cls}`, d: "M16 2 L24 14 A8.5 8.5 0 1 1 8 14 Z" }));
        g.appendChild(svgEl("circle", { class: "tp-map-core", cx: "16", cy: "17", r: "2.6" }));
      }
      svg.appendChild(g);
    } else if (isCargo) {
      svg.appendChild(svgEl("rect", { class: `tp-map-shape ${cls}`, x: "9", y: "9", width: "14", height: "14", rx: "2" }));
      svg.appendChild(svgEl("rect", { class: "tp-map-core", x: "13.5", y: "13.5", width: "5", height: "5", rx: "1" }));
    } else {
      svg.appendChild(svgEl("circle", { class: `tp-map-shape ${cls}`, cx: "16", cy: "16", r: "7.5" }));
      svg.appendChild(svgEl("circle", { class: "tp-map-core", cx: "16", cy: "16", r: "2.5" }));
    }

    wrap.appendChild(svg);

    if (delay > 5) {
      const tagCls = delay > 30 ? "is-severe" : delay > 15 ? "is-late" : "is-warn";
      wrap.appendChild(el("span", { class: `tp-map-delay-tag ${tagCls}`, text: `+${delay}` }));
    }
    return wrap;
  }

  function buildTrainPopupNode(loc, t, delay, maxD, isCargo) {
    const isFollowed = state.followTrainNum === loc.trainNumber;
    const nextRow = nextStationRow(t);
    const route = t ? trainRouteCodes(t) : null;
    return el("div", { class: "tp-popup" }, [
      el("div", { class: "tp-popup-title", text: t ? trainTitle(t) : `Juna ${loc.trainNumber}` }),
      route ? el("div", { text: `${stationName(route.origin)} → ${stationName(route.dest)}` }) : null,
      nextRow ? el("div", { class: "muted", text: `Seuraava: ${stationName(nextRow.stationShortCode)}` }) : null,
      el("div", { text: `Nopeus: ${loc.speed != null ? loc.speed : 0} km/h` }),
      delay > 0
        ? el("div", {
            class: delay > 5 ? "tp-popup-late" : "",
            text: maxD > delay ? `Viive: +${delay} min (huippu +${maxD})` : `Viive: +${delay} min`,
          })
        : el("div", { text: "Aikataulussa" }),
      el("div", { class: "muted", text: isCargo ? "Tavarajuna" : t ? CAT_LABELS[t.trainCategory] || t.trainCategory : "Matkustajajuna" }),
      el("div", { class: "tp-popup-actions" }, [
        el("button", {
          class: "tp-popup-link",
          type: "button",
          text: "Avaa junatiedot",
          on: { click: () => openTrainDetails(loc.trainNumber, loc.departureDate) },
        }),
        el("button", {
          class: "tp-popup-link tp-popup-link-sec",
          type: "button",
          text: isFollowed ? "Lopeta seuranta" : "Seuraa",
          on: {
            click: () => {
              state.followTrainNum = isFollowed ? null : loc.trainNumber;
              renderMapMarkers();
            },
          },
        }),
      ]),
    ]);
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
        attribution: "&copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS User Community",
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
        attribution: "&copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors, and the GIS User Community",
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
      attribution: "&copy; OpenRailwayMap, &copy; OpenStreetMap contributors",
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
      attribution: "&copy; Väylävirasto (CC BY 4.0)",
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
        loadStations().catch(() => []),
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
    const trainByNum = new Map(state.liveTrains.map((t) => [t.trainNumber, t]));
    const delayedOnly = $("mapDelayedOnly").checked;
    const catFilter = $("mapCatFilter") ? $("mapCatFilter").value : "ALL";
    const visibleNums = new Set();
    let visible = 0;
    let delayedCount = 0;
    let followedLatLng = null;

    state.locations.forEach((loc) => {
      const coords = loc.location && loc.location.coordinates;
      if (!Array.isArray(coords) || coords.length < 2) return;
      const lon = coords[0];
      const lat = coords[1];
      const t = trainByNum.get(loc.trainNumber);
      const isCargo = isCargoTrain(t);
      const delay = t ? currentTrainDelay(t) : 0;
      const maxD = t ? maxTrainDelay(t) : 0;
      const isDelayed = delay > 5;

      const bearing = computeTrainBearing(loc, t, lat, lon);
      state.prevLocations.set(loc.trainNumber, { lat, lon, bearing });

      if (isDelayed) delayedCount++;
      if (delayedOnly && !isDelayed) return;
      if (catFilter === "PASSENGER" && isCargo) return;
      if (catFilter === "CARGO" && !isCargo) return;

      visible++;
      visibleNums.add(loc.trainNumber);
      const isFollowed = state.followTrainNum === loc.trainNumber;
      if (isFollowed) followedLatLng = [lat, lon];

      const iconNode = createTrainMarkerNode(delay, bearing, isCargo, isFollowed);
      const icon = L.divIcon({
        className: "tp-train-icon",
        html: iconNode,
        iconSize: [32, 32],
        iconAnchor: [16, 16],
        popupAnchor: [0, -14],
      });
      const zOffset = isFollowed ? 1000 : delay > 30 ? 500 : delay > 15 ? 300 : delay > 5 ? 150 : 0;
      const popupNode = buildTrainPopupNode(loc, t, delay, maxD, isCargo);

      const existing = state.mapMarkers.get(loc.trainNumber);
      if (existing) {
        existing.setLatLng([lat, lon]);
        existing.setIcon(icon);
        existing.setZIndexOffset(zOffset);
        const pop = existing.getPopup();
        if (pop) pop.setContent(popupNode);
        else existing.bindPopup(popupNode);
      } else {
        const marker = L.marker([lat, lon], { icon, zIndexOffset: zOffset });
        marker.bindPopup(popupNode);
        state.mapMarkersLayer.addLayer(marker);
        state.mapMarkers.set(loc.trainNumber, marker);
      }
    });

    for (const [num, marker] of state.mapMarkers.entries()) {
      if (!visibleNums.has(num)) {
        state.mapMarkersLayer.removeLayer(marker);
        state.mapMarkers.delete(num);
      }
    }

    if (followedLatLng) {
      state.map.panTo(followedLatLng, { animate: true });
    }

    const followNote = state.followTrainNum ? ` · Seurataan junaa ${state.followTrainNum}` : "";
    $("mapStats").textContent = `${fmtNum(visible)} junaa kartalla · ${fmtNum(delayedCount)} myöhässä (> 5 min)${followNote}`;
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

  function renderTrainDelayChart(train) {
    const card = $("trainDelayChartCard");
    const box = $("trainDelayChart");
    const sub = $("trainDelayChartSub");
    clear(box);
    const pts = (train.timeTableRows || [])
      .filter((r) => (r.trainStopping || r.commercialStop) && typeof r.differenceInMinutes === "number")
      .map((r) => ({
        code: r.stationShortCode,
        label: stationName(r.stationShortCode),
        delay: Math.max(0, r.differenceInMinutes),
        type: r.type === "ARRIVAL" ? "Saap." : "Lähtö",
        time: fmtTime(r.actualTime || r.liveEstimateTime || r.scheduledTime),
      }));
    if (pts.length < 2) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const peak = Math.max(...pts.map((p) => p.delay));
    const last = pts[pts.length - 1].delay;
    sub.textContent = `Huippu +${peak} min · Viimeisin +${last} min`;

    const w = 900;
    const h = 210;
    const padL = 42;
    const padR = 20;
    const padT = 18;
    const padB = 34;
    const iw = w - padL - padR;
    const ih = h - padT - padB;
    const maxY = Math.max(10, Math.ceil(peak / 5) * 5);
    const xOf = (i) => padL + (i / (pts.length - 1)) * iw;
    const yOf = (v) => padT + ((maxY - v) / maxY) * ih;

    const svg = svgEl("svg", { class: "tp-svg", viewBox: `0 0 ${w} ${h}` });
    for (let s = 0; s <= 4; s++) {
      const val = (maxY * s) / 4;
      const y = yOf(val);
      svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: padL, y1: y, x2: w - padR, y2: y }));
      svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: padL - 6, y: y + 4, "text-anchor": "end" }, [document.createTextNode(`+${Math.round(val)}m`)]));
    }

    const linePts = pts.map((p, i) => `${xOf(i).toFixed(1)},${yOf(p.delay).toFixed(1)}`);
    const areaPts = [`${xOf(0).toFixed(1)},${(h - padB).toFixed(1)}`, ...linePts, `${xOf(pts.length - 1).toFixed(1)},${(h - padB).toFixed(1)}`];
    svg.appendChild(svgEl("polygon", { class: "tp-svg-area", points: areaPts.join(" ") }));
    svg.appendChild(svgEl("polyline", { class: peak > 15 ? "tp-svg-line is-late" : peak > 5 ? "tp-svg-line is-warn" : "tp-svg-line", points: linePts.join(" ") }));

    const step = Math.max(1, Math.ceil(pts.length / 10));
    pts.forEach((p, i) => {
      const x = xOf(i);
      const y = yOf(p.delay);
      const dotCls = p.delay > 30 ? "tp-svg-dot is-severe" : p.delay > 15 ? "tp-svg-dot is-late" : p.delay > 5 ? "tp-svg-dot is-warn" : "tp-svg-dot";
      const dot = svgEl("circle", { class: dotCls, cx: x, cy: y, r: 3.5 });
      dot.addEventListener("mousemove", (ev) => showTooltip(ev, [`${p.label} (${p.type})`, `Aika: ${p.time}`, `Viive: +${p.delay} min`]));
      dot.addEventListener("mouseleave", hideTooltip);
      svg.appendChild(dot);
      if (i % step === 0 || i === pts.length - 1) {
        svg.appendChild(svgEl("text", { class: "tp-svg-axis", x, y: h - 10, "text-anchor": "middle" }, [document.createTextNode(p.code)]));
      }
    });
    box.appendChild(svg);
  }

  async function loadTrainDetails(num, dateStr) {
    if (!num || !dateStr) return;
    $("trainResult").hidden = false;
    const head = $("trainHeaderCard");
    clear(head);
    head.appendChild(el("div", { class: "muted", text: `Haetaan junan ${num} tietoja…` }));
    try {
      await Promise.all([loadStations().catch(() => []), loadCauseMetadata().catch(() => {})]);
      const [details, comp] = await Promise.all([
        apiGet(`/trains/${encodeURIComponent(dateStr)}/${encodeURIComponent(num)}`),
        apiGet(`/compositions/${encodeURIComponent(dateStr)}/${encodeURIComponent(num)}`).catch(() => null),
      ]);
      const train = Array.isArray(details) ? details[0] : null;
      if (!train) {
        clear(head);
        head.appendChild(el("div", { class: "muted", text: `Junaa ${num} ei löytynyt päivälle ${dateStr}.` }));
        $("trainCompCard").hidden = true;
        $("trainDelayChartCard").hidden = true;
        clear($("trainRowsBody"));
        return;
      }
      state.selectedTrain = train;
      state.selectedTrainDate = dateStr;
      renderTrainFavs();

      const route = trainRouteCodes(train);
      const delay = currentTrainDelay(train);
      clear(head);
      head.appendChild(
        el("div", { class: "tp-train-head" }, [
          el("div", null, [
            el("div", { class: "eyebrow", text: `${CAT_LABELS[train.trainCategory] || train.trainCategory} · ${train.operatorShortCode || ""} · ${train.departureDate}` }),
            el("h2", { text: `${trainTitle(train)}: ${stationName(route.origin)} → ${stationName(route.dest)}` }),
          ]),
          el("div", { class: "tp-train-head-actions" }, [
            delayBadge(delay, train.cancelled),
            el("button", { class: "btn btn-sm", type: "button", text: "← Edellinen päivä", on: { click: () => openTrainDetails(train.trainNumber, shiftDateIso(dateStr, -1)) } }),
            el("button", { class: "btn btn-sm", type: "button", text: "Seuraava päivä →", on: { click: () => openTrainDetails(train.trainNumber, shiftDateIso(dateStr, 1)) } }),
            dateStr === todayIso()
              ? el("button", { class: "btn btn-sm", type: "button", text: "Näytä kartalla", on: { click: () => openTrainOnMap(train.trainNumber) } })
              : null,
          ]),
        ])
      );

      renderTrainDelayChart(train);

      // Kalusto (kaikki journeySections-osuudet)
      const compCard = $("trainCompCard");
      const compBody = $("trainCompBody");
      clear(compBody);
      const sections = comp && Array.isArray(comp.journeySections) ? comp.journeySections : [];
      if (sections.length) {
        compCard.hidden = false;
        const first = sections[0];
        $("trainCompSub").textContent =
          sections.length > 1
            ? `${sections.length} kokoonpano-osuutta`
            : `Maksiminopeus ${first.maximumSpeed || "–"} km/h · Pituus ${first.totalLength || "–"} m`;
        sections.forEach((sec) => {
          const secWrap = el("div", { class: "tp-comp-section" });
          if (sections.length > 1) {
            const bOrig = sec.beginTimeTableRow && sec.beginTimeTableRow.stationShortCode;
            const bDest = sec.endTimeTableRow && sec.endTimeTableRow.stationShortCode;
            secWrap.appendChild(
              el("div", {
                class: "tp-comp-section-head",
                text: `${bOrig && bDest ? `${stationName(bOrig)} → ${stationName(bDest)} · ` : ""}Maks. ${sec.maximumSpeed || "–"} km/h · Pituus ${sec.totalLength || "–"} m`,
              })
            );
          }
          const grid = el("div", { class: "tp-comp-grid" });
          (sec.locomotives || []).forEach((loco) => {
            grid.appendChild(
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
            grid.appendChild(
              el("div", { class: "tp-wagon" }, [
                el("div", { class: "tp-wagon-type", text: `Vaunu ${w.salesNumber || w.location || "–"}` }),
                el("div", { class: "tp-wagon-meta", text: `${w.wagonType || "–"}${flags.length ? ` · ${flags.join(", ")}` : ""}` }),
              ])
            );
          });
          secWrap.appendChild(grid);
          compBody.appendChild(secWrap);
        });
      } else {
        compCard.hidden = true;
      }

      // Aikataulurivit + viivesyyt
      const rows = (train.timeTableRows || []).filter((r) => r.trainStopping || r.commercialStop);
      $("trainRowsSub").textContent = `${rows.length} pysähdysriviä`;
      const tbody = $("trainRowsBody");
      clear(tbody);
      rows.forEach((r) => {
        const actual = r.actualTime || r.liveEstimateTime || "";
        const causeText = formatRowCauses(r);
        tbody.appendChild(
          el("tr", { class: r.cancelled ? "is-cancelled" : "" }, [
            el("td", { text: stationLabel(r.stationShortCode) }),
            el("td", { text: r.type === "ARRIVAL" ? "Saapuminen" : "Lähtö" }),
            el("td", { class: "mono", text: fmtTime(r.scheduledTime) }),
            el("td", { class: "mono", text: actual ? fmtTime(actual) : "–" }),
            el("td", { class: "mono", text: r.commercialTrack || "–" }),
            el("td", null, delayBadge(r.differenceInMinutes || 0, r.cancelled)),
            el("td", { class: "tp-cause-cell", text: causeText || "–", title: causeText || "" }),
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
      if (currentTrainDelay(t) < minD) return false;
      return true;
    });

    $("advCountLabel").textContent = `${filtered.length} junaa vastaa hakuehtoja`;
    const body = $("advBody");
    clear(body);
    filtered.slice(0, 100).forEach((t) => {
      const r = trainRouteCodes(t);
      const d = currentTrainDelay(t);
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
    const rFrom = $("routeFrom");
    const rTo = $("routeTo");
    const passengerStations = state.stations.filter((s) => s.passengerTraffic);
    const fillPair = (a, b) => {
      if (!a || !b || a.options.length > 0) return;
      passengerStations.forEach((s) => {
        const label = `${s.stationName.replace(" asema", "")} (${s.stationShortCode})`;
        a.appendChild(el("option", { value: s.stationShortCode, text: label }));
        b.appendChild(el("option", { value: s.stationShortCode, text: label }));
      });
      if (a.querySelector('option[value="HKI"]')) a.value = "HKI";
      if (b.querySelector('option[value="TPE"]')) b.value = "TPE";
    };
    fillPair(orig, dest);
    fillPair(rFrom, rTo);
  }

  // ---------- 2b. SUORA REITTIHAKU (A -> B) ----------
  function findCorridorHistory(fromCode, toCode) {
    const data = state.statsData;
    if (!data || !data.corridors) return null;
    let totalAll = 0;
    let operated = 0;
    let onTime5 = 0;
    Object.values(data.corridors).forEach((list) => {
      (list || []).forEach((row) => {
        if (row[0] === fromCode && row[1] === toCode) {
          totalAll += row[2] || 0;
          operated += row[3] || 0;
          onTime5 += row[5] || 0;
        }
      });
    });
    if (operated < 10) return null;
    return { operated, punctuality: Math.round((onTime5 / operated) * 1000) / 10, totalAll };
  }

  async function searchDirectRoute() {
    const fromCode = $("routeFrom").value;
    const toCode = $("routeTo").value;
    const card = $("routeResultsCard");
    const body = $("routeResultsBody");
    const meta = $("routeHistMeta");
    clear(body);
    if (!fromCode || !toCode || fromCode === toCode) {
      meta.textContent = "Valitse eri lähtö- ja määräasema.";
      card.hidden = true;
      return;
    }
    meta.textContent = "Haetaan suoria yhteyksiä…";
    card.hidden = false;
    try {
      await loadStations().catch(() => []);
      if (!state.statsData) ensureStatsData().catch(() => null);
      let trains = [];
      try {
        trains = await apiGet(`/live-trains/station/${encodeURIComponent(fromCode)}/${encodeURIComponent(toCode)}?include_nonstopping=false`);
      } catch (err) {
        const allFrom = await apiGet(`/live-trains/station/${encodeURIComponent(fromCode)}?arrived_trains=0&arriving_trains=0&departed_trains=0&departing_trains=30&include_nonstopping=false`);
        trains = (Array.isArray(allFrom) ? allFrom : []).filter((t) => {
          const rows = t.timeTableRows || [];
          const fi = rows.findIndex((r) => r.stationShortCode === fromCode && r.type === "DEPARTURE" && (r.trainStopping || r.commercialStop));
          const ti = rows.findIndex((r, idx) => idx > fi && r.stationShortCode === toCode && r.type === "ARRIVAL" && (r.trainStopping || r.commercialStop));
          return fi !== -1 && ti !== -1;
        });
      }
      const hist = findCorridorHistory(fromCode, toCode);
      const nowMs = Date.now() - 5 * 60000;
      const items = [];
      (Array.isArray(trains) ? trains : []).forEach((t) => {
        if (!isPassengerTrain(t)) return;
        const rows = t.timeTableRows || [];
        const depRow = rows.find((r) => r.stationShortCode === fromCode && r.type === "DEPARTURE");
        const arrRow = rows.find((r) => r.stationShortCode === toCode && r.type === "ARRIVAL");
        if (!depRow || !arrRow) return;
        const depIso = depRow.liveEstimateTime || depRow.scheduledTime;
        const arrIso = arrRow.liveEstimateTime || arrRow.scheduledTime;
        const depMs = new Date(depIso).getTime();
        const arrMs = new Date(arrIso).getTime();
        if (Number.isNaN(depMs) || Number.isNaN(arrMs) || arrMs <= depMs || depMs < nowMs) return;
        items.push({ train: t, depRow, arrRow, depIso, arrIso, depMs, durMin: Math.round((arrMs - depMs) / 60000) });
      });
      items.sort((a, b) => a.depMs - b.depMs);

      const histText = hist ? ` · Historiallinen täsmällisyys: ${fmtPct(hist.punctuality)} (${fmtNum(hist.operated)} junaa)` : "";
      meta.textContent = `${items.length} suoraa junaa${histText}`;

      if (!items.length) {
        body.appendChild(el("tr", null, el("td", { colspan: "6", class: "muted", text: "Ei tulevia suoria junia tällä osuudella." })));
        return;
      }
      items.slice(0, 15).forEach((item) => {
        const delay = item.depRow.differenceInMinutes || 0;
        const schedStr = fmtTime(item.depRow.scheduledTime);
        const estStr = fmtTime(item.depIso);
        const depCell = el("td", { class: "mono" });
        if (delay > 0 && estStr !== schedStr) {
          depCell.appendChild(el("span", { class: "tp-time-orig", text: schedStr }));
          depCell.appendChild(el("span", { class: "tp-time-est", text: estStr }));
        } else {
          depCell.textContent = estStr;
        }
        const h = Math.floor(item.durMin / 60);
        const m = item.durMin % 60;
        const durStr = h > 0 ? `${h} t ${m} min` : `${m} min`;
        body.appendChild(
          el("tr", { class: item.train.cancelled ? "is-cancelled" : "" }, [
            depCell,
            el("td", { class: "mono", text: fmtTime(item.arrIso) }),
            el("td", { class: "mono", text: durStr }),
            el("td", null, el("button", { class: "tp-train-link", type: "button", text: trainTitle(item.train), on: { click: () => openTrainDetails(item.train.trainNumber, item.train.departureDate) } })),
            el("td", { class: "mono", text: item.depRow.commercialTrack || "–" }),
            el("td", null, delayBadge(delay, item.train.cancelled)),
          ])
        );
      });
    } catch (e) {
      meta.textContent = "Reittihaku epäonnistui.";
      card.hidden = true;
    }
  }

  // ---------- 3b. RATAVERKKO, CANVAS-LÄMPÖKARTTA & OD-VIRRAT ----------
  function buildHeatPalette() {
    const pal = new Uint8ClampedArray(256 * 4);
    const stops = [
      { pos: 0.0, r: 14, g: 165, b: 233, a: 0 },
      { pos: 0.25, r: 14, g: 165, b: 233, a: 140 },
      { pos: 0.5, r: 34, g: 197, b: 94, a: 190 },
      { pos: 0.75, r: 245, g: 158, b: 11, a: 225 },
      { pos: 1.0, r: 190, g: 18, b: 60, a: 248 },
    ];
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let s0 = stops[0];
      let s1 = stops[stops.length - 1];
      for (let k = 0; k < stops.length - 1; k++) {
        if (t >= stops[k].pos && t <= stops[k + 1].pos) {
          s0 = stops[k];
          s1 = stops[k + 1];
          break;
        }
      }
      const f = (t - s0.pos) / Math.max(1e-6, s1.pos - s0.pos);
      pal[i * 4] = Math.round(s0.r + (s1.r - s0.r) * f);
      pal[i * 4 + 1] = Math.round(s0.g + (s1.g - s0.g) * f);
      pal[i * 4 + 2] = Math.round(s0.b + (s1.b - s0.b) * f);
      pal[i * 4 + 3] = Math.round(s0.a + (s1.a - s0.a) * f);
    }
    return pal;
  }

  const HEAT_PALETTE = buildHeatPalette();

  function createHeatCanvasLayer() {
    if (typeof window.L === "undefined") return null;
    const L = window.L;
    const HeatLayer = L.Layer.extend({
      initialize: function () {
        this._points = [];
        this._canvas = null;
      },
      setPoints: function (pts) {
        this._points = Array.isArray(pts) ? pts : [];
        this._draw();
      },
      onAdd: function (map) {
        this._map = map;
        const canvas = document.createElement("canvas");
        canvas.className = "tp-heat-canvas";
        map.getPanes().overlayPane.appendChild(canvas);
        this._canvas = canvas;
        map.on("moveend zoomend resize", this._draw, this);
        this._draw();
      },
      onRemove: function (map) {
        map.off("moveend zoomend resize", this._draw, this);
        if (this._canvas && this._canvas.parentNode) {
          this._canvas.parentNode.removeChild(this._canvas);
        }
        this._canvas = null;
      },
      _draw: function () {
        const map = this._map;
        const canvas = this._canvas;
        if (!map || !canvas) return;
        const size = map.getSize();
        const w = Math.max(1, size.x);
        const h = Math.max(1, size.y);
        const topLeft = map.containerPointToLayerPoint([0, 0]);
        L.DomUtil.setPosition(canvas, topLeft);
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return;
        ctx.clearRect(0, 0, w, h);
        if (!this._points.length) return;

        let maxW = 0;
        for (let i = 0; i < this._points.length; i++) {
          if (this._points[i][2] > maxW) maxW = this._points[i][2];
        }
        if (maxW <= 0) return;

        const zoom = map.getZoom();
        const radius = Math.max(14, Math.min(44, Math.round(14 + (zoom - 5) * 4.5)));
        const logMax = Math.log1p(maxW);

        for (let i = 0; i < this._points.length; i++) {
          const [lat, lon, val] = this._points[i];
          if (val <= 0) continue;
          const pt = map.latLngToContainerPoint([lat, lon]);
          if (pt.x < -radius || pt.y < -radius || pt.x > w + radius || pt.y > h + radius) continue;
          const alpha = Math.max(0.08, Math.min(0.95, Math.log1p(val) / logMax));
          const grad = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, radius);
          grad.addColorStop(0, `rgba(0,0,0,${alpha})`);
          grad.addColorStop(1, "rgba(0,0,0,0)");
          ctx.fillStyle = grad;
          ctx.fillRect(pt.x - radius, pt.y - radius, radius * 2, radius * 2);
        }

        const img = ctx.getImageData(0, 0, w, h);
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          const a = d[i + 3];
          if (a === 0) continue;
          const p = a * 4;
          d[i] = HEAT_PALETTE[p];
          d[i + 1] = HEAT_PALETTE[p + 1];
          d[i + 2] = HEAT_PALETTE[p + 2];
          d[i + 3] = HEAT_PALETTE[p + 3];
        }
        ctx.putImageData(img, 0, 0);
      },
    });
    return new HeatLayer();
  }

  function syncNetMapDarkClass() {
    const container = $("netMapContainer");
    const darkToggle = $("netDarkTiles");
    if (!container || !darkToggle) return;
    const isDark = darkToggle.checked;
    container.classList.toggle("is-dark", isDark);
    if (state.netMap && state.netMapLayers) {
      const { baseLight, baseDark } = state.netMapLayers;
      if (isDark) {
        if (state.netMap.hasLayer(baseLight)) state.netMap.removeLayer(baseLight);
        if (!state.netMap.hasLayer(baseDark)) baseDark.addTo(state.netMap);
      } else {
        if (state.netMap.hasLayer(baseDark)) state.netMap.removeLayer(baseDark);
        if (!state.netMap.hasLayer(baseLight)) baseLight.addTo(state.netMap);
      }
      renderNetworkMapLayers();
    }
  }

  function initNetMapIfNeeded() {
    if (state.netMap || typeof window.L === "undefined") return;
    const L = window.L;
    const map = L.map("netMapContainer", {
      center: [63.5, 25.8],
      zoom: 6,
      preferCanvas: true,
    });
    const baseLight = L.layerGroup([
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
        attribution: "&copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors",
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
        attribution: "&copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors",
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
    state.netMap = map;
    state.netMapLayers = { baseLight, baseDark };
    state.netEdgesLayer = L.layerGroup().addTo(map);
    state.netHeatLayer = createHeatCanvasLayer();
    if (state.netHeatLayer) state.netHeatLayer.addTo(map);
    state.netOdLayer = L.layerGroup().addTo(map);
    state.netNodesLayer = L.layerGroup().addTo(map);
    $("netDarkTiles").checked = isSiteDark();
    syncNetMapDarkClass();
  }

  async function loadNetworkIfNeeded() {
    if (state.networkData) {
      initNetMapIfNeeded();
      if (state.netMap) state.netMap.invalidateSize();
      renderNetworkView();
      return;
    }
    if (state.networkLoading) return;
    state.networkLoading = true;
    try {
      const res = await fetch("data/network.json", { cache: "no-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      state.networkData = data;
      const yf = $("netYearSel");
      clear(yf);
      yf.appendChild(el("option", { value: "", text: "Kaikki" }));
      (data.years || []).forEach((y) => {
        yf.appendChild(el("option", { value: String(y), text: String(y) }));
      });
      if (state.netYear) yf.value = state.netYear;
      initNetMapIfNeeded();
      if (state.netMap) state.netMap.invalidateSize();
      renderNetworkView();
    } catch (e) {
      const empty = $("netEmptyState");
      empty.textContent = "Verkkodataa (data/network.json) ei ole vielä saatavilla. Aja ensin trainpulse backfill-network ja aggregate.";
      empty.hidden = false;
      $("netMapPanel").hidden = true;
      $("netListsTop").hidden = true;
      $("netListsBottom").hidden = true;
    } finally {
      state.networkLoading = false;
    }
  }

  function aggregateNetwork() {
    const data = state.networkData;
    const catIdxFilter = state.netCat ? data.categories.indexOf(state.netCat) : -1;
    const yearFilter = state.netYear ? Number(state.netYear) : null;
    const edgeAgg = new Map();
    const stAgg = new Map();
    const odAgg = new Map();

    Object.entries(data.byYearCat || {}).forEach(([key, entry]) => {
      const [yrStr, catStr] = key.split("|");
      if (yearFilter !== null && Number(yrStr) !== yearFilter) return;
      if (catIdxFilter !== -1 && Number(catStr) !== catIdxFilter) return;

      (entry.edges || []).forEach(([eIdx, fwd, rev, ds, dc]) => {
        const cur = edgeAgg.get(eIdx) || [0, 0, 0, 0];
        cur[0] += fwd;
        cur[1] += rev;
        cur[2] += ds;
        cur[3] += dc;
        edgeAgg.set(eIdx, cur);
      });
      (entry.stations || []).forEach(([sIdx, orig, dest, passCnt, stopCnt, gSum, gCnt, cancOrig]) => {
        const cur = stAgg.get(sIdx) || [0, 0, 0, 0, 0, 0, 0];
        cur[0] += orig;
        cur[1] += dest;
        cur[2] += passCnt;
        cur[3] += stopCnt;
        cur[4] += gSum;
        cur[5] += gCnt;
        cur[6] += cancOrig;
        stAgg.set(sIdx, cur);
      });
      (entry.od || []).forEach(([oIdx, dIdx, op, canc, ot5, ot3, ds]) => {
        const keyOd = `${oIdx}|${dIdx}`;
        const cur = odAgg.get(keyOd) || [oIdx, dIdx, 0, 0, 0, 0, 0];
        cur[2] += op;
        cur[3] += canc;
        cur[4] += ot5;
        cur[5] += ot3;
        cur[6] += ds;
        odAgg.set(keyOd, cur);
      });
    });

    const days = Math.max(1, (data.coverage && data.coverage.days) || 1);
    return { edgeAgg, stAgg, odAgg, days };
  }

  function makeCurveLatLngs(lat1, lon1, lat2, lon2) {
    const midLat = (lat1 + lat2) / 2;
    const midLon = (lon1 + lon2) / 2;
    const dx = lon2 - lon1;
    const dy = lat2 - lat1;
    const len = Math.hypot(dx, dy) || 1;
    const offset = Math.min(0.85, len * 0.16);
    const cLat = midLat + (dx / len) * offset * 0.6;
    const cLon = midLon - (dy / len) * offset;
    const pts = [];
    const steps = 18;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const omt = 1 - t;
      pts.push([
        omt * omt * lat1 + 2 * omt * t * cLat + t * t * lat2,
        omt * omt * lon1 + 2 * omt * t * cLon + t * t * lon2,
      ]);
    }
    return pts;
  }

  function selectNetHub(sIdx) {
    state.netSelectedStationIdx = sIdx;
    renderNetworkMapLayers();
    renderNetworkHubCard();
    if (sIdx !== null && state.networkData && state.netMap) {
      const st = state.networkData.stations[sIdx];
      if (st && st[2] != null && st[3] != null) {
        state.netMap.panTo([st[2], st[3]], { animate: true });
      }
    }
  }

  function renderNetworkMapLayers() {
    const data = state.networkData;
    const agg = state.netAggCache;
    if (!data || !agg || !state.netMap || typeof window.L === "undefined") return;
    const L = window.L;
    state.netEdgesLayer.clearLayers();
    state.netOdLayer.clearLayers();
    state.netNodesLayer.clearLayers();

    const { edgeAgg, stAgg, odAgg, days } = agg;
    const stations = data.stations;
    const edges = data.edges;
    const isDark = $("netDarkTiles") && $("netDarkTiles").checked;

    // 1. Rataosuudet
    if (state.netEdgeMode !== "off") {
      let maxVol = 0;
      edgeAgg.forEach((v) => {
        const tot = v[0] + v[1];
        if (tot > maxVol) maxVol = tot;
      });
      const logMax = Math.log1p(Math.max(1, maxVol));
      edgeAgg.forEach((v, eIdx) => {
        const pair = edges[eIdx];
        if (!pair) return;
        const sA = stations[pair[0]];
        const sB = stations[pair[1]];
        if (!sA || !sB || sA[2] == null || sA[3] == null || sB[2] == null || sB[3] == null) return;
        const total = v[0] + v[1];
        const avgDelay = v[3] > 0 ? v[2] / v[3] : 0;
        const ratio = Math.log1p(total) / logMax;
        const weight = 1.3 + ratio * 6.5;

        let color = isDark ? "#38bdf8" : "#0284c7";
        if (state.netEdgeMode === "volume") {
          color = ratio > 0.8 ? "#be123c" : ratio > 0.6 ? "#ea580c" : ratio > 0.4 ? "#d97706" : isDark ? "#38bdf8" : "#0284c7";
        } else if (state.netEdgeMode === "delay") {
          color = avgDelay > 12 ? "#be123c" : avgDelay > 7 ? "#ea580c" : avgDelay > 4 ? "#d97706" : isDark ? "#4ade80" : "#15803d";
        } else if (state.netEdgeMode === "balance") {
          const share = total > 0 ? v[0] / total : 0.5;
          color = share > 0.62 ? "#0f766e" : share < 0.38 ? "#c026d3" : isDark ? "#94a3b8" : "#64748b";
        }

        const line = L.polyline([[sA[2], sA[3]], [sB[2], sB[3]]], {
          color,
          weight,
          opacity: state.netHeatMode !== "off" ? 0.48 : 0.78,
        });
        const perDay = (total / days).toLocaleString("fi-FI", { maximumFractionDigits: 1 });
        const pop = el("div", { class: "tp-popup" }, [
          el("div", { class: "tp-popup-title", text: `${sA[1]} – ${sB[1]}` }),
          el("div", { text: `Junia: ${fmtNum(total)} (${perDay}/pv)` }),
          el("div", { class: "muted", text: `Suunnat: ${fmtNum(v[0])} → / ${fmtNum(v[1])} ←` }),
          el("div", { class: "muted", text: `Keskiviive: ${avgDelay.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} min` }),
        ]);
        line.bindPopup(pop);
        state.netEdgesLayer.addLayer(line);
      });
    }

    // 2. Canvas-lämpökartta
    if (state.netHeatLayer) {
      if (state.netHeatMode === "off") {
        state.netHeatLayer.setPoints([]);
      } else {
        const pts = [];
        stAgg.forEach((v, sIdx) => {
          const st = stations[sIdx];
          if (!st || st[2] == null || st[3] == null) return;
          let weight = 0;
          if (state.netHeatMode === "total") weight = v[0] + v[1];
          else if (state.netHeatMode === "origin") weight = v[0];
          else if (state.netHeatMode === "dest") weight = v[1];
          else if (state.netHeatMode === "growth") {
            if (v[5] >= 10) weight = Math.max(0, v[4] / v[5]);
          }
          if (weight > 0) pts.push([st[2], st[3], weight]);
        });
        state.netHeatLayer.setPoints(pts);
      }
    }

    // 3. OD-kaaret
    if (state.netShowOd) {
      const selIdx = state.netSelectedStationIdx;
      const odList = Array.from(odAgg.values());
      const toDraw = selIdx !== null
        ? [
            ...odList.filter((r) => r[0] === selIdx).sort((a, b) => b[2] - a[2]).slice(0, 12).map((r) => ({ r, dir: "out" })),
            ...odList.filter((r) => r[1] === selIdx).sort((a, b) => b[2] - a[2]).slice(0, 12).map((r) => ({ r, dir: "in" })),
          ]
        : odList.sort((a, b) => b[2] - a[2]).slice(0, 15).map((r) => ({ r, dir: "out" }));

      let maxOd = 1;
      toDraw.forEach(({ r }) => { if (r[2] > maxOd) maxOd = r[2]; });

      toDraw.forEach(({ r, dir }) => {
        const sO = stations[r[0]];
        const sD = stations[r[1]];
        if (!sO || !sD || sO[2] == null || sO[3] == null || sD[2] == null || sD[3] == null || r[0] === r[1]) return;
        const pts = makeCurveLatLngs(sO[2], sO[3], sD[2], sD[3]);
        const weight = 1.5 + (r[2] / maxOd) * 4.5;
        const color = dir === "in" ? "#c026d3" : "#0f766e";
        const arc = L.polyline(pts, { color, weight, opacity: selIdx !== null ? 0.85 : 0.45 });
        const avgD = r[2] > 0 ? (r[6] / r[2]).toLocaleString("fi-FI", { maximumFractionDigits: 1 }) : "0";
        arc.bindPopup(
          el("div", { class: "tp-popup" }, [
            el("div", { class: "tp-popup-title", text: `${sO[1]} → ${sD[1]}` }),
            el("div", { text: `Ajetut junat: ${fmtNum(r[2])}` }),
            el("div", { class: "muted", text: `Keskiviive: ${avgD} min` }),
          ])
        );
        state.netOdLayer.addLayer(arc);
      });
    }

    // 4. Klikattavat solmupisteet (Top 45 + valittu)
    const rankedStations = Array.from(stAgg.entries())
      .map(([sIdx, v]) => ({ sIdx, score: v[0] + v[1], v }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    const keepNodes = new Set(rankedStations.slice(0, 45).map((x) => x.sIdx));
    if (state.netSelectedStationIdx !== null) keepNodes.add(state.netSelectedStationIdx);

    keepNodes.forEach((sIdx) => {
      const st = stations[sIdx];
      const v = stAgg.get(sIdx);
      if (!st || !v || st[2] == null || st[3] == null) return;
      const isSel = sIdx === state.netSelectedStationIdx;
      const radius = isSel ? 9 : Math.max(4, Math.min(8, 3 + Math.log10(Math.max(10, v[0] + v[1]))));
      const dot = L.circleMarker([st[2], st[3]], {
        radius,
        color: isSel ? "#ffffff" : isDark ? "#0a0a0a" : "#ffffff",
        weight: isSel ? 2.5 : 1.2,
        fillColor: isSel ? "#be123c" : isDark ? "#e2e8f0" : "#1e293b",
        fillOpacity: isSel ? 0.95 : 0.72,
      });
      dot.on("click", () => selectNetHub(sIdx));
      dot.bindTooltip(`${st[1]} (${st[0]}): ${fmtNum(v[0])} lähtöä · ${fmtNum(v[1])} saap.`, { direction: "top" });
      state.netNodesLayer.addLayer(dot);
    });

    const catText = state.netCat ? CAT_LABELS[state.netCat] || state.netCat : "Kaikki luokat";
    $("netMapStats").textContent = `${catText} · ${fmtNum(edgeAgg.size)} rataosuutta · ${fmtNum(stAgg.size)} liikennepaikkaa`;
  }

  function renderNetworkHubCard() {
    const card = $("netHubCard");
    const resetBtn = $("netResetHubBtn");
    const sIdx = state.netSelectedStationIdx;
    if (sIdx === null || !state.networkData || !state.netAggCache) {
      card.hidden = true;
      resetBtn.hidden = true;
      return;
    }
    const st = state.networkData.stations[sIdx];
    const v = state.netAggCache.stAgg.get(sIdx) || [0, 0, 0, 0, 0, 0, 0];
    if (!st) {
      card.hidden = true;
      resetBtn.hidden = true;
      return;
    }
    card.hidden = false;
    resetBtn.hidden = false;
    $("netHubTitle").textContent = `${st[1]} (${st[0]})`;
    $("netHubSub").textContent = st[4] ? "Matkustaja-asema" : "Tavara- / risteysliikennepaikka";

    const kpis = $("netHubKpis");
    clear(kpis);
    kpis.appendChild(renderKpi("Lähtevät junat", fmtNum(v[0]), `Perutut lähdöt: ${fmtNum(v[6])}`));
    kpis.appendChild(renderKpi("Päättyvät junat", fmtNum(v[1]), "Saapuu määränpäähän"));
    kpis.appendChild(renderKpi("Läpikulku", fmtNum(v[2]), `Pysähdykset: ${fmtNum(v[3])}`));
    const avgG = v[5] > 0 ? v[4] / v[5] : 0;
    const gSign = avgG > 0 ? "+" : "";
    kpis.appendChild(renderKpi("Viiveen kasvu", `${gSign}${avgG.toLocaleString("fi-FI", { maximumFractionDigits: 2 })} min`, "Keskim. per juna"));

    const odList = Array.from(state.netAggCache.odAgg.values());
    const fillOdList = (boxId, items, idxField) => {
      const box = $(boxId);
      clear(box);
      if (!items.length) {
        box.appendChild(el("div", { class: "muted", text: "Ei havaintoja." }));
        return;
      }
      const maxVal = items[0][2] || 1;
      items.forEach((r) => {
        const other = state.networkData.stations[r[idxField]];
        const label = other ? `${other[1]} (${other[0]})` : "–";
        const fill = el("div", { class: `tp-bar-fill ${idxField === 1 ? "is-ok" : "is-cargo"}` });
        fill.style.setProperty("width", `${Math.max(4, (r[2] / maxVal) * 100)}%`);
        box.appendChild(
          el("div", { class: "tp-bar-row tp-net-clickable", on: { click: () => selectNetHub(r[idxField]) } }, [
            el("span", { class: "tp-bar-label", text: label }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: fmtNum(r[2]) }),
          ])
        );
      });
    };
    fillOdList("netHubOutList", odList.filter((r) => r[0] === sIdx).sort((a, b) => b[2] - a[2]).slice(0, 10), 1);
    fillOdList("netHubInList", odList.filter((r) => r[1] === sIdx).sort((a, b) => b[2] - a[2]).slice(0, 10), 0);
  }

  function renderNetworkView() {
    const data = state.networkData;
    if (!data) return;
    const cov = data.coverage || {};
    if (!cov.days) {
      const empty = $("netEmptyState");
      empty.textContent = "Verkko-, asema- ja tavaraliikennevirtojen dataa ei ole vielä kerätty. Aja ensin trainpulse backfill-network Pi:llä.";
      empty.hidden = false;
      $("netMapPanel").hidden = true;
      $("netListsTop").hidden = true;
      $("netListsBottom").hidden = true;
      $("netCoverageLabel").textContent = "0 päivää";
      return;
    }
    $("netEmptyState").hidden = true;
    $("netMapPanel").hidden = false;
    $("netListsTop").hidden = false;
    $("netListsBottom").hidden = false;
    $("netCoverageLabel").textContent = `Kattavuus: ${cov.fromDate} – ${cov.toDate} (${fmtNum(cov.days)} pv)`;

    const agg = aggregateNetwork();
    state.netAggCache = agg;
    renderNetworkMapLayers();
    renderNetworkHubCard();

    const stations = data.stations;
    const stRows = Array.from(agg.stAgg.entries()).map(([sIdx, v]) => ({ sIdx, st: stations[sIdx], v })).filter((x) => x.st);

    const fillRankBars = (boxId, rows, getter, cls) => {
      const box = $(boxId);
      clear(box);
      const sorted = rows.filter((x) => getter(x.v) > 0).sort((a, b) => getter(b.v) - getter(a.v)).slice(0, 15);
      if (!sorted.length) {
        box.appendChild(el("div", { class: "muted", text: "Ei dataa." }));
        return;
      }
      const maxVal = getter(sorted[0].v) || 1;
      sorted.forEach((x) => {
        const val = getter(x.v);
        const fill = el("div", { class: `tp-bar-fill ${cls}` });
        fill.style.setProperty("width", `${Math.max(4, (val / maxVal) * 100)}%`);
        box.appendChild(
          el("div", { class: "tp-bar-row tp-net-clickable", on: { click: () => selectNetHub(x.sIdx) } }, [
            el("span", { class: "tp-bar-label", text: `${x.st[1]} (${x.st[0]})` }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: fmtNum(val) }),
          ])
        );
      });
    };

    fillRankBars("netTopOrigins", stRows, (v) => v[0], "is-ok");
    fillRankBars("netTopDests", stRows, (v) => v[1], "is-cargo");

    // Top 15 vilkkainta rataosuutta
    const edgeRows = Array.from(agg.edgeAgg.entries())
      .map(([eIdx, v]) => ({ pair: data.edges[eIdx], total: v[0] + v[1], fwd: v[0], rev: v[1], avgD: v[3] > 0 ? v[2] / v[3] : 0 }))
      .filter((x) => x.pair && stations[x.pair[0]] && stations[x.pair[1]])
      .sort((a, b) => b.total - a.total)
      .slice(0, 15);
    const eBox = $("netTopEdges");
    clear(eBox);
    eBox.appendChild(
      el("table", { class: "tp-table" }, [
        el("thead", null, el("tr", null, [
          el("th", { text: "Rataosuus" }),
          el("th", { text: "Junia/pv" }),
          el("th", { text: "Yhteensä" }),
          el("th", { text: "Keskiviive" }),
        ])),
        el("tbody", null, edgeRows.map((x) =>
          el("tr", null, [
            el("td", { text: `${stations[x.pair[0]][1]} – ${stations[x.pair[1]][1]}` }),
            el("td", { class: "mono", text: (x.total / agg.days).toLocaleString("fi-FI", { maximumFractionDigits: 1 }) }),
            el("td", { class: "mono", text: fmtNum(x.total) }),
            el("td", { class: "mono", text: `${x.avgD.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} min` }),
          ])
        )),
      ])
    );

    // Pullonkaula-asemat (Top 15 viiveen kasvu)
    const bnRows = stRows
      .filter((x) => x.v[5] >= 20)
      .map((x) => ({ sIdx: x.sIdx, st: x.st, avgGrowth: x.v[4] / x.v[5], count: x.v[5] }))
      .sort((a, b) => b.avgGrowth - a.avgGrowth)
      .slice(0, 15);
    const bnBox = $("netBottlenecks");
    clear(bnBox);
    if (!bnRows.length) {
      bnBox.appendChild(el("div", { class: "muted", text: "Liian vähän havaintoja pullonkaula-analyysiin." }));
    } else {
      bnBox.appendChild(
        el("table", { class: "tp-table" }, [
          el("thead", null, el("tr", null, [
            el("th", { text: "Liikennepaikka" }),
            el("th", { text: "Viiveen kasvu" }),
            el("th", { text: "Havainnot" }),
          ])),
          el("tbody", null, bnRows.map((x) =>
            el("tr", { class: "tp-net-clickable", on: { click: () => selectNetHub(x.sIdx) } }, [
              el("td", { text: `${x.st[1]} (${x.st[0]})` }),
              el("td", { class: `mono tp-corridor-delta ${x.avgGrowth > 0.2 ? "is-late" : "is-ok"}`, text: `${x.avgGrowth > 0 ? "+" : ""}${x.avgGrowth.toLocaleString("fi-FI", { maximumFractionDigits: 2 })} min` }),
              el("td", { class: "mono", text: fmtNum(x.count) }),
            ])
          )),
        ])
      );
    }
  }

  async function drawGraphicalSchedule() {
    const origin = $("graphOrigin").value;
    const dest = $("graphDest").value;
    const dateStr = $("graphDate").value || todayIso();
    const wantPass = $("graphPassenger").checked;
    const wantCargo = $("graphCargo").checked;
    const bothDirs = $("graphBothDirs") ? $("graphBothDirs").checked : false;
    const showSched = $("graphShowSched") ? $("graphShowSched").checked : false;
    const winMode = $("graphWindow") ? $("graphWindow").value : "all";
    const box = $("graphCanvas");
    clear(box);
    if (!origin || !dest || origin === dest) {
      $("graphTitle").textContent = "Valitse eri lähtö- ja määräasema";
      return;
    }

    $("graphTitle").textContent = `Haetaan päivän ${dateStr} junia…`;
    $("graphSub").textContent = bothDirs ? `${origin} ⇄ ${dest}` : `${origin} → ${dest}`;
    try {
      const trains = await apiGet(`/trains/${encodeURIComponent(dateStr)}`);
      const fwdTrains = [];
      const revTrains = [];
      trains.forEach((t) => {
        if (t.cancelled) return;
        const isCargo = isCargoTrain(t);
        if (isCargo && !wantCargo) return;
        if (!isCargo && !isPassengerTrain(t)) return;
        if (!isCargo && !wantPass) return;
        const codes = (t.timeTableRows || []).map((r) => r.stationShortCode);
        const oIdx = codes.indexOf(origin);
        const dIdx = codes.lastIndexOf(dest);
        if (oIdx !== -1 && dIdx !== -1 && oIdx < dIdx) {
          fwdTrains.push(t);
        } else if (bothDirs) {
          const roIdx = codes.indexOf(dest);
          const rdIdx = codes.lastIndexOf(origin);
          if (roIdx !== -1 && rdIdx !== -1 && roIdx < rdIdx) revTrains.push(t);
        }
      });

      const matching = [...fwdTrains, ...revTrains];
      if (!matching.length) {
        $("graphTitle").textContent = "Ei junia valitulla osuudella";
        box.appendChild(el("div", { class: "tp-empty", text: "Kokeile toista asema- tai luokkavalintaa." }));
        return;
      }

      const refList = fwdTrains.length ? fwdTrains : revTrains;
      const refFrom = fwdTrains.length ? origin : dest;
      const refTo = fwdTrains.length ? dest : origin;
      const longest = refList.reduce((a, b) => ((a.timeTableRows || []).length >= (b.timeTableRows || []).length ? a : b));
      const codes = longest.timeTableRows.map((r) => r.stationShortCode);
      const oIdx = codes.indexOf(refFrom);
      const dIdx = codes.lastIndexOf(refTo);
      const routeStations = [];
      const seen = new Set();
      for (let i = oIdx; i <= dIdx; i++) {
        if (!seen.has(codes[i])) {
          seen.add(codes[i]);
          routeStations.push(codes[i]);
        }
      }
      if (!fwdTrains.length) routeStations.reverse();

      const base = new Date(`${dateStr}T00:00:00`);
      let minMin = 0;
      let maxMin = 1440;
      if (winMode === "now6h" && dateStr === todayIso()) {
        const nowM = (Date.now() - base.getTime()) / 60000;
        minMin = Math.max(0, Math.floor((nowM - 180) / 30) * 30);
        maxMin = Math.min(1440, minMin + 360);
      }

      const padL = 70;
      const padR = 20;
      const padT = 24;
      const padB = 34;
      const w = 1440;
      const h = Math.max(300, Math.min(720, routeStations.length * 16 + padT + padB));
      const innerW = w - padL - padR;
      const innerH = h - padT - padB;
      const xOf = (min) => padL + ((min - minMin) / Math.max(1, maxMin - minMin)) * innerW;
      const yOf = (idx) => padT + (idx / Math.max(1, routeStations.length - 1)) * innerH;

      const svg = svgEl("svg", { class: "tp-svg", viewBox: `0 0 ${w} ${h}`, width: w, height: h });

      const hrStep = maxMin - minMin <= 420 ? 1 : 2;
      for (let m = Math.ceil(minMin / 60) * 60; m <= maxMin; m += hrStep * 60) {
        const x = xOf(m);
        svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: x, y1: padT, x2: x, y2: h - padB }));
        svg.appendChild(svgEl("text", { class: "tp-svg-axis", x, y: h - 10, "text-anchor": "middle" }, [document.createTextNode(`${String(Math.floor(m / 60)).padStart(2, "0")}:00`)]));
      }

      const step = Math.max(1, Math.ceil(routeStations.length / 22));
      routeStations.forEach((code, idx) => {
        if (idx % step !== 0 && idx !== routeStations.length - 1) return;
        const y = yOf(idx);
        svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: padL, y1: y, x2: w - padR, y2: y }));
        svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: padL - 8, y: y + 4, "text-anchor": "end" }, [document.createTextNode(code)]));
      });

      const stIdxMap = new Map(routeStations.map((c, i) => [c, i]));
      const drawTrain = (t, isReturn) => {
        const pts = [];
        const schedPts = [];
        (t.timeTableRows || []).forEach((r) => {
          const sIdx = stIdxMap.get(r.stationShortCode);
          if (sIdx == null) return;
          const time = r.actualTime || r.liveEstimateTime || r.scheduledTime;
          const mins = (new Date(time).getTime() - base.getTime()) / 60000;
          if (mins >= minMin && mins <= maxMin) pts.push(`${xOf(mins).toFixed(1)},${yOf(sIdx).toFixed(1)}`);
          if (showSched && r.scheduledTime) {
            const sMin = (new Date(r.scheduledTime).getTime() - base.getTime()) / 60000;
            if (sMin >= minMin && sMin <= maxMin) schedPts.push(`${xOf(sMin).toFixed(1)},${yOf(sIdx).toFixed(1)}`);
          }
        });
        if (showSched && schedPts.length >= 2) {
          svg.appendChild(svgEl("polyline", { class: "tp-svg-line is-sched", points: schedPts.join(" ") }));
        }
        if (pts.length < 2) return;
        const delay = currentTrainDelay(t);
        const cls =
          delay > 5
            ? "tp-svg-line is-late"
            : isCargoTrain(t)
              ? "tp-svg-line is-cargo"
              : isReturn
                ? "tp-svg-line is-return"
                : "tp-svg-line";
        const poly = svgEl("polyline", { class: cls, points: pts.join(" ") });
        const dirLabel = isReturn ? `${dest} → ${origin}` : `${origin} → ${dest}`;
        poly.addEventListener("mousemove", (ev) => showTooltip(ev, [trainTitle(t), dirLabel, `Viive: +${delay} min`, CAT_LABELS[t.trainCategory] || t.trainCategory]));
        poly.addEventListener("mouseleave", hideTooltip);
        poly.addEventListener("click", () => openTrainDetails(t.trainNumber, t.departureDate));
        svg.appendChild(poly);
      };

      fwdTrains.forEach((t) => drawTrain(t, false));
      revTrains.forEach((t) => drawTrain(t, true));

      if (dateStr === todayIso()) {
        const nowMin = (Date.now() - base.getTime()) / 60000;
        if (nowMin >= minMin && nowMin <= maxMin) {
          const nx = xOf(nowMin);
          svg.appendChild(svgEl("line", { class: "tp-svg-now", x1: nx, y1: padT, x2: nx, y2: h - padB }));
        }
      }

      $("graphTitle").textContent = `${bothDirs ? `${origin} ⇄ ${dest}` : `${origin} → ${dest}`} (${dateStr})`;
      $("graphSub").textContent = `${matching.length} junaa (${fwdTrains.length} meno, ${revTrains.length} paluu) · ${routeStations.length} liikennepaikkaa`;
      box.appendChild(svg);
    } catch (e) {
      $("graphTitle").textContent = "Kulkukaavion haku epäonnistui";
    }
  }

  // ---------- 6. TILASTOT (data/stats.json) ----------
  async function loadStatsIfNeeded() {
    if (state.statsData) {
      renderStatistics();
      return;
    }
    const data = await ensureStatsData();
    if (!data) {
      clear($("statsKpis"));
      $("statsKpis").appendChild(el("div", { class: "kpi" }, [el("span", { text: "Virhe" }), el("b", { text: "Ei dataa" }), el("span", { class: "delta", text: "stats.json ei ole saatavilla" })]));
      return;
    }
    renderStatistics();
  }

  function populateYearSelects(years) {
    const yf = $("statsYearFrom");
    const yt = $("statsYearTo");
    if (!yf || !yt) return;
    clear(yf);
    clear(yt);
    yf.appendChild(el("option", { value: "", text: "Kaikki" }));
    yt.appendChild(el("option", { value: "", text: "Kaikki" }));
    years.forEach((y) => {
      yf.appendChild(el("option", { value: String(y), text: String(y) }));
      yt.appendChild(el("option", { value: String(y), text: String(y) }));
    });
    if (state.statsYearFrom) yf.value = state.statsYearFrom;
    if (state.statsYearTo) yt.value = state.statsYearTo;
  }

  function percentileFromHist(hist, edges, q) {
    if (!Array.isArray(hist) || !Array.isArray(edges) || !hist.length) return null;
    const total = hist.reduce((s, n) => s + (n || 0), 0);
    if (!total) return null;
    const target = total * q;
    let acc = 0;
    for (let i = 0; i < hist.length; i++) {
      acc += hist[i] || 0;
      if (acc >= target) {
        if (i < edges.length) return edges[i];
        return `>${edges[edges.length - 1]}`;
      }
    }
    return `>${edges[edges.length - 1]}`;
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
    const addPeriod = (p, op, ot, ds, canc) => {
      let entry = periodMap.get(p);
      if (!entry) {
        entry = [0, 0, 0, 0];
        periodMap.set(p, entry);
      }
      entry[0] += op;
      entry[1] += ot;
      entry[2] += ds;
      entry[3] += canc || 0;
    };

    const yoyMap = new Map(); // year -> Array(12) of [totalAll, operated, cancelled, onTime, delaySum]
    const getYoy = (yr) => {
      let arr = yoyMap.get(yr);
      if (!arr) {
        arr = Array.from({ length: 12 }, () => [0, 0, 0, 0, 0]);
        yoyMap.set(yr, arr);
      }
      return arr;
    };

    (data.monthly || []).forEach((row) => {
      const pStr = String(row[0]);
      const yr = Number(pStr.slice(0, 4));
      const mo = Number(pStr.slice(5, 7));
      if (!inYear(yr)) return;
      if (catIdxFilter !== -1 && row[1] !== catIdxFilter) return;
      totalAll += row[2];
      operated += row[3];
      cancelled += row[4];
      onTime += row[5];
      severe += row[6];
      delaySum += row[7];
      if (state.statsRes === "monthly") addPeriod(pStr, row[3], row[5], row[7], row[4]);
      else if (state.statsRes === "yearly") addPeriod(String(yr), row[3], row[5], row[7], row[4]);
      if (mo >= 1 && mo <= 12) {
        const slot = getYoy(yr)[mo - 1];
        slot[0] += row[2];
        slot[1] += row[3];
        slot[2] += row[4];
        slot[3] += row[5];
        slot[4] += row[7];
      }
    });

    if (state.statsRes === "weekly") {
      (data.weekly || []).forEach((row) => {
        const yr = Number(String(row[0]).slice(0, 4));
        if (!inYear(yr)) return;
        if (catIdxFilter !== -1 && row[1] !== catIdxFilter) return;
        addPeriod(row[0], row[2], row[3], row[4], row[5] || 0);
      });
    }

    const timeline = Array.from(periodMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([period, v]) => {
        const op = v[0];
        const canc = v[3];
        const tot = op + canc;
        return {
          label: period,
          punctuality: op ? Math.round((v[1] / op) * 1000) / 10 : 100,
          avgDelay: op ? Math.round((v[2] / op) * 10) / 10 : 0,
          cancelRate: tot ? Math.round((canc / tot) * 1000) / 10 : 0,
          cancelled: canc,
          total: op,
        };
      });

    const maWin = state.statsRes === "weekly" ? 4 : state.statsRes === "yearly" ? 2 : 3;
    timeline.forEach((pt, idx) => {
      const start = Math.max(0, idx - (maWin - 1));
      const slice = timeline.slice(start, idx + 1);
      pt.trend = Math.round((slice.reduce((s, x) => s + x.punctuality, 0) / slice.length) * 10) / 10;
    });

    const hourly = Array.from({ length: 24 }, () => [0, 0, 0]);
    const weekdayHourly = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => [0, 0, 0]));
    const weekdays = Array.from({ length: 7 }, () => [0, 0, 0]);
    const seasonality = Array.from({ length: 12 }, () => [0, 0, 0]);
    const buckets = [0, 0, 0, 0, 0];
    const edges = data.delayHistEdges || [];
    const delayHist = edges.length ? new Array(edges.length + 1).fill(0) : [];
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
      if (Array.isArray(entry.weekdayHourly)) {
        entry.weekdayHourly.forEach((row, wd) => {
          if (!Array.isArray(row) || !weekdayHourly[wd]) return;
          row.forEach((v, hr) => {
            if (!weekdayHourly[wd][hr]) return;
            weekdayHourly[wd][hr][0] += v[0] || 0;
            weekdayHourly[wd][hr][1] += v[1] || 0;
            weekdayHourly[wd][hr][2] += v[2] || 0;
          });
        });
      }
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
      if (Array.isArray(entry.delayHist) && delayHist.length) {
        entry.delayHist.forEach((v, i) => {
          if (i < delayHist.length) delayHist[i] += v || 0;
        });
      }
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

    const p50 = percentileFromHist(delayHist, edges, 0.5);
    const p90 = percentileFromHist(delayHist, edges, 0.9);
    const p95 = percentileFromHist(delayHist, edges, 0.95);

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
        label: (data.causeNames && data.causeNames[code]) || state.causeMap.get(code) || `Koodi ${code}`,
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

    const yoyYears = Array.from(yoyMap.keys()).sort((a, b) => b - a).slice(0, 6);
    const yoySeries = yoyYears.map((yr) => ({
      year: yr,
      months: yoyMap.get(yr).map((v) => ({
        totalAll: v[0],
        operated: v[1],
        punctuality: v[1] ? Math.round((v[3] / v[1]) * 1000) / 10 : null,
        avgDelay: v[1] ? Math.round((v[4] / v[1]) * 10) / 10 : null,
        cancelRate: v[0] ? Math.round((v[2] / v[0]) * 1000) / 10 : null,
      })),
    }));

    return {
      summary: {
        totalAll,
        operated,
        cancelled,
        cancellationRate: totalAll ? Math.round((cancelled / totalAll) * 1000) / 10 : 0,
        punctuality: operated ? Math.round((onTime / operated) * 1000) / 10 : 100,
        avgDelay: operated ? Math.round((delaySum / operated) * 10) / 10 : 0,
        delayHours: Math.round(delaySum / 60),
        p50,
        p90,
        p95,
        severe,
        severeRate: operated ? Math.round((severe / operated) * 1000) / 10 : 0,
      },
      timeline,
      maWin,
      hourly: hourly.map((v, h) => ({
        label: `${String(h).padStart(2, "0")}`,
        punctuality: v[0] ? Math.round((v[1] / v[0]) * 1000) / 10 : 100,
        avgDelay: v[0] ? Math.round((v[2] / v[0]) * 10) / 10 : 0,
        total: v[0],
      })),
      weekdayHourly,
      yoySeries,
      worstDays: Array.isArray(data.worstDays) ? data.worstDays : [],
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

  function renderTimelineSvg(container, data, showAvgDelay, showCancel) {
    clear(container);
    if (!data.length) {
      container.appendChild(el("div", { class: "tp-empty", text: "Ei dataa valitulla suodattimella." }));
      return;
    }
    const w = 960;
    const h = 250;
    const padL = 46;
    const padR = showAvgDelay || showCancel ? 46 : 18;
    const padT = 18;
    const padB = 34;
    const iw = w - padL - padR;
    const ih = h - padT - padB;
    const minP = Math.max(0, Math.floor((Math.min(...data.map((d) => d.punctuality)) - 5) / 5) * 5);
    const maxP = 100;
    const maxD = Math.max(5, Math.ceil(Math.max(...data.map((d) => d.avgDelay))));
    const maxC = Math.max(5, Math.ceil(Math.max(...data.map((d) => d.cancelRate || 0))));

    const xOf = (i) => padL + (data.length === 1 ? iw / 2 : (i / (data.length - 1)) * iw);
    const yP = (p) => padT + ((maxP - p) / Math.max(1, maxP - minP)) * ih;
    const yD = (d) => padT + ((maxD - d) / maxD) * ih;
    const yC = (c) => padT + ((maxC - c) / maxC) * ih;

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
    } else if (showCancel) {
      svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: w - padR + 6, y: padT + 4 }, [document.createTextNode(`${maxC}%`)]));
      svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: w - padR + 6, y: h - padB + 4 }, [document.createTextNode("0%")]));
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
    if (showCancel) {
      const cPts = data.map((d, i) => `${xOf(i).toFixed(1)},${yC(d.cancelRate || 0).toFixed(1)}`);
      svg.appendChild(svgEl("polyline", { class: "tp-svg-line is-late", points: cPts.join(" ") }));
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
        showTooltip(ev, [
          d.label,
          `Täsmällisyys: ${fmtPct(d.punctuality)}`,
          `Keskiviive: ${d.avgDelay} min`,
          `Perutut: ${fmtPct(d.cancelRate)} (${fmtNum(d.cancelled)})`,
          `Junia: ${fmtNum(d.total)}`,
        ])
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

  function renderHeatmapSvg(container, weekdayHourly) {
    clear(container);
    const hasData = weekdayHourly.some((row) => row.some((slot) => slot[0] > 0));
    if (!hasData) {
      container.appendChild(el("div", { class: "tp-empty", text: "Lämpökartta vaatii päivitetyn stats.json-tiedoston." }));
      return;
    }
    const cellW = 34;
    const cellH = 26;
    const padL = 36;
    const padT = 22;
    const w = padL + 24 * cellW + 8;
    const h = padT + 7 * cellH + 8;
    const svg = svgEl("svg", { class: "tp-svg", viewBox: `0 0 ${w} ${h}` });

    for (let hr = 0; hr < 24; hr++) {
      svg.appendChild(
        svgEl("text", { class: "tp-svg-axis", x: padL + hr * cellW + cellW / 2, y: 14, "text-anchor": "middle" }, [
          document.createTextNode(String(hr).padStart(2, "0")),
        ])
      );
    }

    WEEKDAY_LABELS.forEach((wdLabel, wd) => {
      svg.appendChild(
        svgEl("text", { class: "tp-svg-axis", x: padL - 8, y: padT + wd * cellH + cellH / 2 + 4, "text-anchor": "end" }, [
          document.createTextNode(wdLabel),
        ])
      );
      for (let hr = 0; hr < 24; hr++) {
        const slot = weekdayHourly[wd][hr];
        const op = slot[0];
        const ot = slot[1];
        const ds = slot[2];
        const pct = op > 0 ? (ot / op) * 100 : null;
        let lvl = "is-empty";
        if (pct !== null) {
          if (pct >= 90) lvl = "is-lvl-0";
          else if (pct >= 85) lvl = "is-lvl-1";
          else if (pct >= 80) lvl = "is-lvl-2";
          else if (pct >= 75) lvl = "is-lvl-3";
          else lvl = "is-lvl-4";
        }
        const rect = svgEl("rect", {
          class: `tp-heatmap-cell ${lvl}`,
          x: padL + hr * cellW,
          y: padT + wd * cellH,
          width: cellW - 2,
          height: cellH - 2,
          rx: 3,
        });
        if (pct !== null) {
          const avgD = (ds / op).toLocaleString("fi-FI", { maximumFractionDigits: 1 });
          rect.addEventListener("mousemove", (ev) =>
            showTooltip(ev, [`${wdLabel} klo ${String(hr).padStart(2, "0")}`, `Täsmällisyys: ${fmtPct(pct)}`, `Keskiviive: ${avgD} min`, `Junia: ${fmtNum(op)}`])
          );
          rect.addEventListener("mouseleave", hideTooltip);
        }
        svg.appendChild(rect);
      }
    });
    container.appendChild(svg);
  }

  function renderYoYSvg(container, legendBox, series, metric) {
    clear(container);
    clear(legendBox);
    if (!series.length) {
      container.appendChild(el("div", { class: "tp-empty", text: "Ei vuositietoja vertailuun." }));
      return;
    }
    const vals = [];
    series.forEach((s) => s.months.forEach((m) => { if (m[metric] != null) vals.push(m[metric]); }));
    if (!vals.length) {
      container.appendChild(el("div", { class: "tp-empty", text: "Ei dataa valitulle mittarille." }));
      return;
    }
    const w = 960;
    const h = 240;
    const padL = 46;
    const padR = 16;
    const padT = 16;
    const padB = 30;
    const iw = w - padL - padR;
    const ih = h - padT - padB;
    const minV = metric === "punctuality" ? Math.max(0, Math.floor((Math.min(...vals) - 5) / 5) * 5) : 0;
    const maxV = metric === "punctuality" ? 100 : Math.max(5, Math.ceil(Math.max(...vals)));
    const xOf = (i) => padL + (i / 11) * iw;
    const yOf = (v) => padT + ((maxV - v) / Math.max(1, maxV - minV)) * ih;
    const unit = metric === "avgDelay" ? "m" : "%";

    const svg = svgEl("svg", { class: "tp-svg", viewBox: `0 0 ${w} ${h}` });
    for (let s = 0; s <= 4; s++) {
      const val = minV + ((maxV - minV) * s) / 4;
      const y = yOf(val);
      svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: padL, y1: y, x2: w - padR, y2: y }));
      svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: padL - 6, y: y + 4, "text-anchor": "end" }, [document.createTextNode(`${Math.round(val)}${unit}`)]));
    }
    MONTH_LABELS.forEach((mo, i) => {
      svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: xOf(i), y: h - 10, "text-anchor": "middle" }, [document.createTextNode(mo)]));
    });

    series.forEach((s, sIdx) => {
      const segments = [];
      let cur = [];
      s.months.forEach((m, i) => {
        if (m[metric] == null) {
          if (cur.length >= 2) segments.push(cur);
          cur = [];
        } else {
          cur.push(`${xOf(i).toFixed(1)},${yOf(m[metric]).toFixed(1)}`);
        }
      });
      if (cur.length >= 2) segments.push(cur);
      segments.forEach((pts) => {
        svg.appendChild(svgEl("polyline", { class: `tp-svg-line is-yoy-${sIdx}`, points: pts.join(" ") }));
      });
      legendBox.appendChild(
        el("span", { class: "tp-leg-item" }, [el("i", { class: `tp-leg-dot is-yoy-${sIdx}` }), String(s.year)])
      );
    });
    container.appendChild(svg);
  }

  function renderWorstDays(container, worstDays) {
    clear(container);
    if (!worstDays.length) {
      container.appendChild(el("div", { class: "tp-empty", text: "Päiväkohtainen lista vaatii päivitetyn stats.json-tiedoston." }));
      return;
    }
    const table = el("table", { class: "tp-table" }, [
      el("thead", null, el("tr", null, [
        el("th", { text: "Päivä" }),
        el("th", { text: "Täsmällisyys" }),
        el("th", { text: "Keskiviive" }),
        el("th", { text: "Perutut" }),
        el("th", { text: "Vakavat (> 30 min)" }),
        el("th", { text: "Junia" }),
      ])),
      el("tbody", null, worstDays.map((row) => {
        const [dStr, tot, op, canc, ot, sev, ds] = row;
        const punct = op ? (ot / op) * 100 : 100;
        const avgD = op ? ds / op : 0;
        const cancelRate = tot ? (canc / tot) * 100 : 0;
        return el("tr", null, [
          el("td", { class: "mono", text: dStr }),
          el("td", { class: "mono", text: fmtPct(punct) }),
          el("td", { class: "mono", text: `${avgD.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} min` }),
          el("td", { class: "mono", text: `${fmtPct(cancelRate)} (${fmtNum(canc)})` }),
          el("td", { class: "mono", text: fmtNum(sev) }),
          el("td", { class: "mono", text: fmtNum(tot) }),
        ]);
      })),
    ]);
    container.appendChild(table);
  }

  function exportStatsCsv() {
    if (!state.lastExportRows.length) return;
    const header = ["jakso", "tasmallisyys_pct", "keskiviive_min", "peruutus_pct", "perutut_kpl", "ajetut_junat"];
    const lines = [header.join(";")];
    state.lastExportRows.forEach((r) => {
      lines.push([r.label, r.punctuality, r.avgDelay, r.cancelRate, r.cancelled, r.total].join(";"));
    });
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `trainpulse-tilastot-${state.statsRes}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function renderStatistics() {
    if (!state.statsData) return;
    const agg = aggregateFilteredStats();
    const s = agg.summary;
    state.lastExportRows = agg.timeline;

    const kpis = $("statsKpis");
    clear(kpis);
    kpis.appendChild(renderKpi("Täsmällisyys", fmtPct(s.punctuality), "Enintään 5 min myöhässä"));
    const pSub = s.p50 != null && s.p90 != null ? `P50 ${s.p50} · P90 ${s.p90} · P95 ${s.p95 ?? "–"} min` : "Ajetut junat";
    kpis.appendChild(renderKpi("Keskiviive", `${s.avgDelay.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} min`, pSub));
    kpis.appendChild(renderKpi("Junia yhteensä", fmtNum(s.operated), `Kaikki: ${fmtNum(s.totalAll)}`));
    kpis.appendChild(renderKpi("Perutut junat", fmtPct(s.cancellationRate), `${fmtNum(s.cancelled)} kpl`));
    kpis.appendChild(renderKpi("Vakavat viiveet", fmtPct(s.severeRate), `> 30 min: ${fmtNum(s.severe)} kpl`));
    kpis.appendChild(renderKpi("Viivetunnit", `${fmtNum(s.delayHours)} h`, "Yhteensä ajassa"));

    const sub = state.statsData.latestDate ? `Data päivitetty asti ${state.statsData.latestDate}` : "";
    $("statsTimelineSub").textContent = sub
      ? `Osuus junista enintään 5 min myöhässä · ${agg.maWin} jakson liukuva ka. · ${sub}`
      : `Osuus junista enintään 5 min myöhässä · ${agg.maWin} jakson liukuva ka.`;

    renderTimelineSvg($("chartTimeline"), agg.timeline, state.statsShowAvgDelay, state.statsShowCancel);
    renderBarSvg($("chartHourly"), agg.hourly);
    renderHeatmapSvg($("chartHeatmap"), agg.weekdayHourly);
    renderYoYSvg($("chartYoY"), $("yoyLegend"), agg.yoySeries, state.yoyMetric);
    renderBarSvg($("chartWeekdays"), agg.weekdays);
    renderBarSvg($("chartSeasonality"), agg.seasonality);
    renderWorstDays($("chartWorstDays"), agg.worstDays);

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
    tWrap.appendChild(
      el("table", { class: "tp-table" }, [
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
      ])
    );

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

    renderPhase3Stats();
  }

  function renderPhase3Stats() {
    const data = state.statsData;
    if (!data) return;
    const catIdxFilter = state.statsCat ? data.categories.indexOf(state.statsCat) : -1;
    const yFrom = state.statsYearFrom ? Number(state.statsYearFrom) : -Infinity;
    const yTo = state.statsYearTo ? Number(state.statsYearTo) : Infinity;
    const inYear = (yr) => yr >= yFrom && yr <= yTo;

    // 1. Kirimiskyky
    const rec = [0, 0, 0, 0, 0, 0, 0];
    const detMap = new Map();
    const catCauseMap = new Map();
    Object.entries(data.byYearCat || {}).forEach(([key, entry]) => {
      const [yrStr, catStr] = key.split("|");
      const yr = Number(yrStr);
      const cIdx = Number(catStr);
      if (!inYear(yr)) return;
      if (catIdxFilter !== -1 && cIdx !== catIdxFilter) return;
      if (Array.isArray(entry.recovery)) {
        entry.recovery.forEach((val, i) => { rec[i] += val || 0; });
      }
      if (Array.isArray(entry.detailedCauses)) {
        entry.detailedCauses.forEach(([code, cnt]) => {
          detMap.set(code, (detMap.get(code) || 0) + cnt);
        });
      }
      if (Array.isArray(entry.causes)) {
        const cm = catCauseMap.get(cIdx) || new Map();
        entry.causes.forEach(([code, cnt]) => cm.set(code, (cm.get(code) || 0) + cnt));
        catCauseMap.set(cIdx, cm);
      }
    });

    const recCard = $("cardRecovery");
    const recBox = $("chartRecovery");
    clear(recBox);
    if (rec[6] > 0) {
      recCard.hidden = false;
      const avgDep = (rec[3] / rec[6]).toLocaleString("fi-FI", { maximumFractionDigits: 1 });
      const avgPeak = (rec[4] / rec[6]).toLocaleString("fi-FI", { maximumFractionDigits: 1 });
      const avgFinal = (rec[5] / rec[6]).toLocaleString("fi-FI", { maximumFractionDigits: 1 });
      $("recoverySub").textContent = `Otos: ${fmtNum(rec[6])} junaa · Lähtö ka. +${avgDep} → Huippu +${avgPeak} → Saapuminen +${avgFinal} min`;
      const depLate = rec[0];
      const recPct = depLate > 0 ? (rec[1] / depLate) * 100 : 0;
      const worPct = (rec[2] / rec[6]) * 100;
      const rows = [
        { label: "Kiri myöhässä lähdöstä ajoissa perille", val: `${fmtPct(recPct)} (${fmtNum(rec[1])}/${fmtNum(depLate)})`, pct: recPct, cls: "is-ok" },
        { label: "Viivästyi lisää matkan aikana (> +2 min)", val: `${fmtPct(worPct)} (${fmtNum(rec[2])})`, pct: worPct, cls: "is-late" },
      ];
      rows.forEach((r) => {
        const fill = el("div", { class: `tp-bar-fill ${r.cls}` });
        fill.style.setProperty("width", `${Math.max(1, r.pct)}%`);
        recBox.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("span", { class: "tp-bar-label", text: r.label }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: r.val }),
          ])
        );
      });
    } else {
      recCard.hidden = true;
    }

    // 2. Lähijunalinjat (A-Z)
    const commCard = $("cardCommuterLines");
    const commBox = $("chartCommuterLines");
    clear(commBox);
    const commAgg = new Map();
    if (data.commuterLines) {
      Object.entries(data.commuterLines).forEach(([yrStr, list]) => {
        if (!inYear(Number(yrStr))) return;
        (list || []).forEach(([line, ta, op, canc, ot5, ot3, ds]) => {
          const cur = commAgg.get(line) || [0, 0, 0, 0, 0, 0];
          cur[0] += ta; cur[1] += op; cur[2] += canc; cur[3] += ot5; cur[4] += ot3; cur[5] += ds;
          commAgg.set(line, cur);
        });
      });
    }
    if (commAgg.size > 0) {
      commCard.hidden = false;
      const lines = Array.from(commAgg.entries())
        .map(([line, v]) => ({ line, ta: v[0], op: v[1], canc: v[2], ot5: v[3], ot3: v[4], ds: v[5] }))
        .sort((a, b) => a.line.localeCompare(b.line, "fi"));
      commBox.appendChild(
        el("table", { class: "tp-table" }, [
          el("thead", null, el("tr", null, [
            el("th", { text: "Linja" }),
            el("th", { text: "≤ 3 min" }),
            el("th", { text: "≤ 5 min" }),
            el("th", { text: "Keskiviive" }),
            el("th", { text: "Perutut" }),
            el("th", { text: "Junia" }),
          ])),
          el("tbody", null, lines.map((r) =>
            el("tr", null, [
              el("td", { class: "mono", text: r.line }),
              el("td", { class: "mono", text: fmtPct(r.op ? (r.ot3 / r.op) * 100 : 100) }),
              el("td", { class: "mono", text: fmtPct(r.op ? (r.ot5 / r.op) * 100 : 100) }),
              el("td", { class: "mono", text: `${r.op ? (r.ds / r.op).toLocaleString("fi-FI", { maximumFractionDigits: 1 }) : 0} min` }),
              el("td", { class: "mono", text: fmtPct(r.ta ? (r.canc / r.ta) * 100 : 0) }),
              el("td", { class: "mono", text: fmtNum(r.op) }),
            ])
          )),
        ])
      );
    } else {
      commCard.hidden = true;
    }

    // 3. Pääradat & yhteysvälit
    const corrCard = $("cardCorridors");
    const corrBox = $("chartCorridors");
    clear(corrBox);
    const corrAgg = new Map();
    if (data.corridors) {
      Object.entries(data.corridors).forEach(([key, list]) => {
        const [yrStr, catStr] = key.split("|");
        if (!inYear(Number(yrStr))) return;
        if (catIdxFilter !== -1 && Number(catStr) !== catIdxFilter) return;
        (list || []).forEach(([orig, dest, ta, op, canc, ot5, fds, dds, recCnt, depLate]) => {
          const ck = `${orig}|${dest}`;
          const cur = corrAgg.get(ck) || [orig, dest, 0, 0, 0, 0, 0, 0, 0, 0];
          cur[2] += ta; cur[3] += op; cur[4] += canc; cur[5] += ot5;
          cur[6] += fds; cur[7] += dds; cur[8] += recCnt; cur[9] += depLate;
          corrAgg.set(ck, cur);
        });
      });
    }
    if (corrAgg.size > 0) {
      corrCard.hidden = false;
      const rows = Array.from(corrAgg.values()).sort((a, b) => b[2] - a[2]).slice(0, 20);
      corrBox.appendChild(
        el("table", { class: "tp-table" }, [
          el("thead", null, el("tr", null, [
            el("th", { text: "Yhteysväli" }),
            el("th", { text: "Täsmällisyys" }),
            el("th", { text: "Lähtö → Saap." }),
            el("th", { text: "Kiri %" }),
            el("th", { text: "Junia" }),
          ])),
          el("tbody", null, rows.map((r) => {
            const avgDep = r[3] ? (r[7] / r[3]).toLocaleString("fi-FI", { maximumFractionDigits: 1 }) : "0";
            const avgFin = r[3] ? (r[6] / r[3]).toLocaleString("fi-FI", { maximumFractionDigits: 1 }) : "0";
            return el("tr", null, [
              el("td", { class: "mono", text: `${r[0]} → ${r[1]}` }),
              el("td", { class: "mono", text: fmtPct(r[3] ? (r[5] / r[3]) * 100 : 100) }),
              el("td", { class: "mono", text: `+${avgDep} → +${avgFin} m` }),
              el("td", { class: "mono", text: r[9] > 0 ? fmtPct((r[8] / r[9]) * 100) : "–" }),
              el("td", { class: "mono", text: fmtNum(r[3]) }),
            ]);
          })),
        ])
      );
    } else {
      corrCard.hidden = true;
    }

    // 4. Tarkimmat myöhästymissyyt
    const detCard = $("cardDetailedCauses");
    const detBox = $("chartDetailedCauses");
    clear(detBox);
    const detNames = data.detailedCauseNames || {};
    const detList = Array.from(detMap.entries())
      .map(([code, cnt]) => ({ label: detNames[code] || state.detailedCauseMap.get(code) || `Alakoodi ${code}`, cnt }))
      .sort((a, b) => b.cnt - a.cnt)
      .slice(0, 15);
    if (detList.length > 0) {
      detCard.hidden = false;
      const maxD = detList[0].cnt || 1;
      detList.forEach((d) => {
        const fill = el("div", { class: "tp-bar-fill is-late" });
        fill.style.setProperty("width", `${Math.max(2, (d.cnt / maxD) * 100)}%`);
        detBox.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("span", { class: "tp-bar-label", text: d.label, title: d.label }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: fmtNum(d.cnt) }),
          ])
        );
      });
    } else {
      detCard.hidden = true;
    }

    // 5. Kategoria x Myöhästymissyy
    const ccCard = $("cardCatCauses");
    const ccBox = $("chartCatCauses");
    clear(ccBox);
    if (catCauseMap.size > 0) {
      ccCard.hidden = false;
      Array.from(catCauseMap.entries()).sort((a, b) => a[0] - b[0]).forEach(([cIdx, cm]) => {
        const catName = CAT_LABELS[data.categories[cIdx]] || data.categories[cIdx];
        const top3 = Array.from(cm.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([code, cnt]) => `${(data.causeNames && data.causeNames[code]) || state.causeMap.get(code) || code} (${fmtNum(cnt)})`)
          .join(" · ");
        if (!top3) return;
        ccBox.appendChild(
          el("div", { class: "tp-cat-cause-block" }, [
            el("div", { class: "tp-cat-cause-title", text: catName }),
            el("div", { class: "tp-cat-cause-items", text: top3 }),
          ])
        );
      });
    } else {
      ccCard.hidden = true;
    }
  }

  // ---------- SYVÄLINKIT ----------
  function applyDeepLinkFromHash() {
    const raw = location.hash.slice(1);
    const qIdx = raw.indexOf("?");
    if (qIdx < 0) return;
    const tab = raw.slice(0, qIdx);
    const params = new URLSearchParams(raw.slice(qIdx + 1));
    if (tab === "junat" && params.get("n")) {
      const n = Number(params.get("n"));
      const d = params.get("d") || todayIso();
      if (n > 0) {
        $("trainNumInput").value = String(n);
        $("trainDateInput").value = d;
        loadTrainDetails(n, d);
      }
    } else if (tab === "asemat" && params.get("s")) {
      const code = params.get("s").toUpperCase();
      loadStations().then(() => {
        const st = state.stationMap.get(code);
        if (st) selectStation(st);
      }).catch(() => {});
    } else if (tab === "kartta" && params.get("train")) {
      const num = Number(params.get("train"));
      if (num > 0) state.followTrainNum = num;
    } else if (tab === "verkko") {
      if (params.get("cat") != null) {
        state.netCat = params.get("cat");
        document.querySelectorAll("#netCatChips .chip").forEach((b) =>
          b.setAttribute("aria-pressed", String(b.dataset.netCat === state.netCat))
        );
      }
      if (params.get("heat")) {
        state.netHeatMode = params.get("heat");
        $("netHeatMode").value = state.netHeatMode;
      }
      if (params.get("st")) {
        const code = params.get("st").toUpperCase();
        loadNetworkIfNeeded().then(() => {
          if (!state.networkData) return;
          const idx = state.networkData.stations.findIndex((s) => s[0] === code);
          if (idx >= 0) selectNetHub(idx);
        }).catch(() => {});
      }
    } else if (tab === "tilastot") {
      if (params.get("cat") != null) {
        state.statsCat = params.get("cat");
        document.querySelectorAll("#statsCatChips .chip").forEach((b) =>
          b.setAttribute("aria-pressed", String(b.dataset.stCat === state.statsCat))
        );
      }
      if (params.get("from")) state.statsYearFrom = params.get("from");
      if (params.get("to")) state.statsYearTo = params.get("to");
    }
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
    } else if (tab === "verkko") {
      setTimeout(() => loadNetworkIfNeeded(), 30);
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

  function highlightSuggestion(items, idx) {
    items.forEach((btn, i) => btn.classList.toggle("is-active", i === idx));
    if (idx >= 0 && items[idx]) items[idx].scrollIntoView({ block: "nearest" });
  }

  function bindEvents() {
    $("liveRefreshBtn").addEventListener("click", refreshLiveDashboard);
    $("liveTableSearch").addEventListener("input", (e) => {
      state.liveSearch = e.target.value;
      renderLiveTable();
    });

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

    // Asemahaku + näppäimistönavigaatio + ulkopuolelta sulkeminen
    const searchInput = $("stationSearchInput");
    const sugBox = $("stationSuggestions");
    searchInput.addEventListener("input", () => {
      const q = searchInput.value.trim().toLowerCase();
      clear(sugBox);
      state.suggestionIdx = -1;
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
          el("button", { class: "tp-suggestion", type: "button", on: { click: () => selectStation(s) } }, [
            el("span", { text: s.stationName }),
            el("span", { class: "muted mono", text: s.stationShortCode }),
          ])
        );
      });
      sugBox.hidden = false;
    });
    searchInput.addEventListener("keydown", (e) => {
      if (sugBox.hidden) return;
      const items = Array.from(sugBox.querySelectorAll(".tp-suggestion"));
      if (!items.length) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        state.suggestionIdx = (state.suggestionIdx + 1) % items.length;
        highlightSuggestion(items, state.suggestionIdx);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        state.suggestionIdx = (state.suggestionIdx - 1 + items.length) % items.length;
        highlightSuggestion(items, state.suggestionIdx);
      } else if (e.key === "Enter" && state.suggestionIdx >= 0) {
        e.preventDefault();
        items[state.suggestionIdx].click();
      } else if (e.key === "Escape") {
        sugBox.hidden = true;
        state.suggestionIdx = -1;
      }
    });
    document.addEventListener("click", (e) => {
      if (!sugBox.hidden && !e.target.closest(".tp-search-box")) {
        sugBox.hidden = true;
        state.suggestionIdx = -1;
      }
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

    // Suora reittihaku (A -> B)
    $("routeSearchBtn").addEventListener("click", searchDirectRoute);
    $("routeSwapBtn").addEventListener("click", () => {
      const a = $("routeFrom");
      const b = $("routeTo");
      const tmp = a.value;
      a.value = b.value;
      b.value = tmp;
    });

    // Rataverkko & heatmap
    document.querySelectorAll("#netCatChips .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.netCat = btn.dataset.netCat;
        document.querySelectorAll("#netCatChips .chip").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        renderNetworkView();
      });
    });
    $("netYearSel").addEventListener("change", (e) => {
      state.netYear = e.target.value;
      renderNetworkView();
    });
    $("netHeatMode").addEventListener("change", (e) => {
      state.netHeatMode = e.target.value;
      renderNetworkMapLayers();
    });
    $("netEdgeMode").addEventListener("change", (e) => {
      state.netEdgeMode = e.target.value;
      renderNetworkMapLayers();
    });
    $("netShowOd").addEventListener("change", (e) => {
      state.netShowOd = e.target.checked;
      renderNetworkMapLayers();
    });
    $("netDarkTiles").addEventListener("change", syncNetMapDarkClass);
    $("netResetHubBtn").addEventListener("click", () => selectNetHub(null));
    $("netHubClearBtn").addEventListener("click", () => selectNetHub(null));

    // Kartta
    $("mapDelayedOnly").addEventListener("change", renderMapMarkers);
    $("mapCatFilter").addEventListener("change", renderMapMarkers);
    $("mapRefreshBtn").addEventListener("click", refreshMapData);
    $("mapDarkTiles").addEventListener("change", syncMapDarkClass);
    const syncMapWithSiteTheme = () => {
      if (state.map) {
        $("mapDarkTiles").checked = isSiteDark();
        syncMapDarkClass();
      }
      if (state.netMap) {
        $("netDarkTiles").checked = isSiteDark();
        syncNetMapDarkClass();
      }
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
    $("graphSwapBtn").addEventListener("click", () => {
      const orig = $("graphOrigin");
      const dest = $("graphDest");
      const tmp = orig.value;
      orig.value = dest.value;
      dest.value = tmp;
    });
    document.querySelectorAll("#graphPresets .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        loadStations().then(() => {
          $("graphOrigin").value = btn.dataset.orig;
          $("graphDest").value = btn.dataset.dest;
          drawGraphicalSchedule();
        }).catch(() => {});
      });
    });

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
      if (state.statsYearFrom && state.statsYearTo && Number(state.statsYearFrom) > Number(state.statsYearTo)) {
        state.statsYearTo = state.statsYearFrom;
        $("statsYearTo").value = state.statsYearTo;
      }
      renderStatistics();
    });
    $("statsYearTo").addEventListener("change", (e) => {
      state.statsYearTo = e.target.value;
      if (state.statsYearFrom && state.statsYearTo && Number(state.statsYearTo) < Number(state.statsYearFrom)) {
        state.statsYearFrom = state.statsYearTo;
        $("statsYearFrom").value = state.statsYearFrom;
      }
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
    $("statsShowCancel").addEventListener("change", (e) => {
      state.statsShowCancel = e.target.checked;
      renderStatistics();
    });
    $("yoyMetric").addEventListener("change", (e) => {
      state.yoyMetric = e.target.value;
      renderStatistics();
    });
    $("statsExportCsvBtn").addEventListener("click", exportStatsCsv);
    document.querySelectorAll("[data-expand]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const card = btn.closest("[data-card]");
        if (!card) return;
        const exp = card.classList.toggle("is-expanded");
        btn.textContent = exp ? "Pienennä" : "Laajenna";
      });
    });

    window.addEventListener("hashchange", applyDeepLinkFromHash);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stopAllTimers();
      else startTabTimers(state.activeTab);
    });
  }

  window.PulseUI.initTheme();
  bindEvents();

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
    normalize: (raw) => String(raw || "").split("?")[0],
    onShow: (t) => {
      state.activeTab = t;
      startTabTimers(t);
    },
  });
  tabsApi.showTab(tabsApi.initialTab());
  applyDeepLinkFromHash();
})();
