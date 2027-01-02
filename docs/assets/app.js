(function () {
  "use strict";

  const API_BASE = "https://rata.digitraffic.fi/api/v1";
  const DIGITRAFFIC_USER = "B4tmanAI/TrainPulse 1.0";
  const TABS = ["tilanne", "asemat", "junat", "kartta", "verkko", "kaavio", "tilastot"];
  const TAB_KEY = "tp-tab";
  const FAV_STATIONS_KEY = "tp-fav-stations";
  const FAV_TRAINS_KEY = "tp-fav-trains";
  const TRAIN_HISTORY_SHARDS = 16;
  const DEFAULT_PAGE_TITLE = "Junaliikenne · TrainPulse";
  const ORIGIN_TAB_BACK_LABELS = {
    tilanne: "← Takaisin Tilannekuvaan",
    asemat: "← Takaisin Asematauluun",
    kartta: "← Takaisin kartalle",
    verkko: "← Takaisin rataverkkoon",
    kaavio: "← Takaisin kulkukaavioon",
    tilastot: "← Takaisin tilastoihin",
  };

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
    messagesByTrain: new Map(),
    messagesFetchedAt: 0,
    locations: [],
    locationsByTrain: new Map(),
    prevLocations: new Map(),
    lastLiveAt: null,
    statsUpdatedAt: null,
    liveScope: "",
    liveTheme: "delays",
    liveTableStatus: "ALL",
    liveSearch: "",
    liveSort: { key: "delay", dir: "desc" },
    stationCat: "ALL",
    selectedStation: null,
    stationTrains: [],
    suggestionIdx: -1,
    selectedTrain: null,
    selectedTrainNum: null,
    selectedTrainDate: todayIso(),
    selectedTrainComp: null,
    selectedTrainLoc: null,
    trainReturnTab: null,
    trainHistoryShards: new Map(),
    trainLoadSeq: 0,
    trainMiniMap: null,
    trainMiniMapLayers: null,
    trainMiniMapMarker: null,
    trainMiniMapFor: null,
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
    timers: { live: null, station: null, map: null, train: null },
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

  function runViewTransition(updateFn, afterFn) {
    const reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (document.startViewTransition && !reduced) {
      try {
        const transition = document.startViewTransition(updateFn);
        if (afterFn) transition.finished.finally(afterFn);
        return;
      } catch (e) {}
    }
    updateFn();
    if (afterFn) afterFn();
  }

  function setTrainFocusMode(active, opts) {
    const cfg = opts || {};
    const searchPanel = $("trainSearchPanel");
    const advPanel = $("trainAdvPanel");
    const resultWrap = $("trainResult");
    const apply = () => {
      if (searchPanel) searchPanel.hidden = active;
      if (advPanel) advPanel.hidden = active;
      if (resultWrap) resultWrap.hidden = !active;
      const originBtn = $("trainBackOriginBtn");
      if (originBtn) {
        const label = active && state.trainReturnTab ? ORIGIN_TAB_BACK_LABELS[state.trainReturnTab] : "";
        if (label) {
          originBtn.textContent = label;
          originBtn.hidden = false;
        } else {
          originBtn.hidden = true;
        }
      }
      const focusDate = $("trainFocusDate");
      if (focusDate && state.selectedTrainDate) focusDate.value = state.selectedTrainDate;
      const todayBtn = $("trainFocusTodayBtn");
      if (todayBtn) todayBtn.hidden = !active || state.selectedTrainDate === todayIso();
    };
    const after = () => {
      if (active && cfg.moveFocus) {
        const heading = $("trainFocusHeading");
        if (heading) heading.focus({ preventScroll: true });
        else if ($("trainBackBaseBtn")) $("trainBackBaseBtn").focus({ preventScroll: true });
      } else if (!active && cfg.focusSearch && $("trainNumInput")) {
        $("trainNumInput").focus({ preventScroll: true });
      }
    };
    runViewTransition(apply, after);
  }

  function navigateToTrain(trainNumber, dateStr, opts) {
    const cfg = opts || {};
    const num = Number(trainNumber);
    if (!Number.isFinite(num) || num <= 0) return;
    const d = dateStr || todayIso();
    const targetHash = `junat?n=${encodeURIComponent(num)}&d=${encodeURIComponent(d)}`;
    $("trainNumInput").value = String(num);
    $("trainDateInput").value = d;
    if (cfg.replaceHistory) {
      if (history && history.replaceState) history.replaceState(null, "", `#${targetHash}`);
      tabsApi.showTab("junat");
      loadTrainDetails(num, d);
      return;
    }
    if (location.hash.slice(1) !== targetHash) {
      location.hash = targetHash;
      window.scrollTo(0, 0);
    } else {
      tabsApi.showTab("junat");
      loadTrainDetails(num, d);
      window.scrollTo(0, 0);
    }
  }

  function openTrainDetails(trainNumber, dateStr, opts) {
    const cfg = opts || {};
    if (cfg.fromBaseSearch) {
      state.trainReturnTab = null;
    } else if (state.activeTab && state.activeTab !== "junat") {
      state.trainReturnTab = state.activeTab;
    }
    navigateToTrain(trainNumber, dateStr || todayIso(), { replaceHistory: Boolean(cfg.replaceHistory) });
  }

  function closeTrainDetails(opts) {
    const cfg = opts || {};
    const wasActive = state.selectedTrainNum !== null || !$("trainResult").hidden;
    state.trainLoadSeq++;
    destroyTrainMiniMap();
    state.selectedTrain = null;
    state.selectedTrainNum = null;
    state.selectedTrainComp = null;
    state.selectedTrainLoc = null;
    state.trainReturnTab = null;
    document.title = DEFAULT_PAGE_TITLE;
    if (wasActive || cfg.force) {
      setTrainFocusMode(false, { focusSearch: cfg.focusSearch !== false });
    }
    if (cfg.updateHash !== false && location.hash.slice(1) !== "junat") {
      location.hash = "junat";
    }
    renderTrainFavs();
    renderAdvancedSearch();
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

  // ---------- MATKUSTAJATIEDOTTEET (JUNIEN YHTEYDESSÄ) ----------
  const ROUTINE_NOTICE_PATTERNS = [
    /^vain kaukojunien lipulla\.?$/i,
    /^vr:n liikennöimä junayhteys\.?$/i,
  ];
  const DISRUPTION_NOTICE_RE = /myöhä|korva|bussi|puuttuu|ratatyö|pime|peru|syy:|häiriö|huomio!|muutoksia/i;
  const MESSAGE_KIND_ORDER = { disruption: 0, info: 1, routine: 2 };

  function classifyMessageText(text) {
    const clean = String(text || "").trim();
    if (!clean) return "routine";
    if (ROUTINE_NOTICE_PATTERNS.some((re) => re.test(clean))) return "routine";
    if (DISRUPTION_NOTICE_RE.test(clean)) return "disruption";
    return "info";
  }

  function extractMessageText(m) {
    if (!m || typeof m !== "object") return "";
    const vt = m.video && m.video.text;
    const at = m.audio && m.audio.text;
    return String(
      (vt && (vt.fi || vt.en || vt.sv)) ||
      (at && (at.fi || at.en || at.sv)) ||
      ""
    ).trim();
  }

  function indexMessages(list) {
    const map = new Map();
    (Array.isArray(list) ? list : []).forEach((m) => {
      if (!m || m.trainNumber == null) return;
      const text = extractMessageText(m);
      if (!text) return;
      const kind = classifyMessageText(text);
      if (kind === "routine") return;
      const num = Number(m.trainNumber);
      if (!Number.isFinite(num)) return;
      const arr = map.get(num) || [];
      const depDate = m.trainDepartureDate ? String(m.trainDepartureDate).slice(0, 10) : "";
      const dup = arr.some((x) => x.text === text && x.departureDate === depDate);
      if (!dup) {
        arr.push({
          text,
          kind,
          departureDate: depDate,
          stations: Array.isArray(m.stations) ? m.stations : [],
          startValidity: m.startValidity || "",
          endValidity: m.endValidity || "",
        });
      }
      map.set(num, arr);
    });
    map.forEach((arr) => {
      arr.sort((a, b) => (MESSAGE_KIND_ORDER[a.kind] ?? 1) - (MESSAGE_KIND_ORDER[b.kind] ?? 1));
    });
    state.messages = Array.isArray(list) ? list : [];
    state.messagesByTrain = map;
    state.messagesFetchedAt = Date.now();
  }

  async function ensureMessages(force) {
    if (!force && state.messagesFetchedAt && Date.now() - state.messagesFetchedAt < 60000) {
      return state.messages;
    }
    try {
      const list = await apiGet("/passenger-information/active");
      indexMessages(list);
      return state.messages;
    } catch (e) {
      return state.messages;
    }
  }

  function getTrainMessages(trainNumber, departureDate) {
    const arr = state.messagesByTrain.get(Number(trainNumber));
    if (!arr || !arr.length) return [];
    const targetDate = departureDate ? String(departureDate).slice(0, 10) : "";
    if (!targetDate) return arr;
    return arr.filter((m) => !m.departureDate || m.departureDate === targetDate);
  }

  function trainNoticePill(train) {
    if (!train) return null;
    const msgs = getTrainMessages(train.trainNumber, train.departureDate);
    if (!msgs.length) return null;
    const hasDisruption = msgs.some((m) => m.kind === "disruption");
    const label = msgs.length > 1 ? `Tiedote (${msgs.length})` : "Tiedote";
    const tip = msgs.map((m) => m.text).join("\n—\n");
    const cls = hasDisruption ? "tp-notice-pill" : "tp-notice-pill is-info";
    return el("span", { class: cls, text: label, title: tip });
  }

  function indexLocations(list) {
    const map = new Map();
    (Array.isArray(list) ? list : []).forEach((loc) => {
      if (!loc || loc.trainNumber == null) return;
      map.set(Number(loc.trainNumber), loc);
    });
    state.locations = Array.isArray(list) ? list : [];
    state.locationsByTrain = map;
  }

  // ---------- 1. TILANNEKUVA (SafetyPulse-inspiraatio) ----------
  const CORE_CATEGORIES = ["Long-distance", "Commuter", "Cargo"];

  function scopedLiveTrains() {
    const base = state.liveTrains.filter((t) => CORE_CATEGORIES.includes(t.trainCategory));
    if (!state.liveScope) return base;
    return base.filter((t) => t.trainCategory === state.liveScope);
  }

  function scopeLabelFi(scope) {
    if (!scope) return "Kaikki junat";
    return CAT_LABELS[scope] || scope;
  }

  function computeMedian(values) {
    if (!values.length) return 0;
    const sorted = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  const MONTH_LABELS_GEN = [
    "tammikuun", "helmikuun", "maaliskuun", "huhtikuun", "toukokuun", "kesäkuun",
    "heinäkuun", "elokuun", "syyskuun", "lokakuun", "marraskuun", "joulukuun",
  ];
  const SEASON_LABELS_GEN = ["talven", "kevään", "kesän", "syksyn"];
  const MONTH_TO_SEASON = [0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 0];

  function computeEasterSunday(year) {
    // Meeus/Jones/Butcher -algoritmi gregoriaaniselle kalenterille
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(year, month - 1, day);
  }

  function isFinnishHoliday(date) {
    const y = date.getFullYear();
    const m = date.getMonth() + 1;
    const d = date.getDate();
    const wd = date.getDay(); // 0=su, 5=pe, 6=la

    // Kiinteät pyhäpäivät ja jouluaatto
    if (
      (m === 1 && (d === 1 || d === 6)) ||
      (m === 5 && d === 1) ||
      (m === 12 && (d === 6 || d === 24 || d === 25 || d === 26))
    ) {
      return true;
    }
    // Juhannusaatto (pe 19.–25.6.) ja juhannuspäivä (la 20.–26.6.)
    if (m === 6 && ((wd === 5 && d >= 19 && d <= 25) || (wd === 6 && d >= 20 && d <= 26))) {
      return true;
    }
    // Pyhäinpäivä (la 31.10.–6.11.)
    if (wd === 6 && ((m === 10 && d === 31) || (m === 11 && d >= 1 && d <= 6))) {
      return true;
    }
    // Pääsiäiseen sidotut pyhät: pitkäperjantai (-2), 1. (0) & 2. (+1) pääsiäispäivä, helatorstai (+39), helluntaipäivä (+49)
    const easter = computeEasterSunday(y);
    const curMid = new Date(y, m - 1, d);
    const diffDays = Math.round((curMid - easter) / 86400000);
    return diffDays === -2 || diffDays === 0 || diffDays === 1 || diffDays === 39 || diffDays === 49;
  }

  function computeNormBaseline(scope) {
    const data = state.statsData;
    if (!data || !data.byYearCat || !Array.isArray(data.categories)) return null;
    const catIdx = scope ? data.categories.indexOf(scope) : -1;
    const now = new Date();
    const realWd = (now.getDay() + 6) % 7; // Ma=0..Su=6
    const month = now.getMonth(); // 0..11
    const hr = now.getHours();
    const isHoliday = isFinnishHoliday(now);
    const cmpWd = isHoliday ? 6 : realWd; // Arkipyhänä verrataan sunnuntaihin
    const wdShort = WEEKDAY_LABELS[cmpWd].toLowerCase();
    const years = Array.isArray(data.years) && data.years.length ? data.years : [];
    const yearRange = years.length
      ? (years[0] === years[years.length - 1] ? String(years[0]) : `${years[0]}–${years[years.length - 1]}`)
      : "";

    const sumMwh = (months) => {
      const hourly = Array.from({ length: 24 }, () => [0, 0, 0]);
      if (!Array.isArray(data.monthWeekdayHourly)) return { hourly, op: 0, ot: 0, ds: 0 };
      const cats = catIdx !== -1 ? [catIdx] : data.categories.map((_, i) => i);
      cats.forEach((ci) => {
        const catData = data.monthWeekdayHourly[ci];
        if (!Array.isArray(catData)) return;
        months.forEach((mi) => {
          const wdData = catData[mi] && catData[mi][cmpWd];
          if (!Array.isArray(wdData)) return;
          wdData.forEach((slot, h) => {
            if (!slot || !hourly[h]) return;
            hourly[h][0] += slot[0] || 0;
            hourly[h][1] += slot[1] || 0;
            hourly[h][2] += slot[2] || 0;
          });
        });
      });
      const cur = hourly[hr] || [0, 0, 0];
      return { hourly, op: cur[0], ot: cur[1], ds: cur[2] };
    };

    const sumAllMonths = () => {
      const hourly = Array.from({ length: 24 }, () => [0, 0, 0]);
      Object.entries(data.byYearCat).forEach(([key, entry]) => {
        const cIdx = Number(key.split("|")[1]);
        if (catIdx !== -1 && cIdx !== catIdx) return;
        if (!Array.isArray(entry.weekdayHourly) || !entry.weekdayHourly[cmpWd]) return;
        entry.weekdayHourly[cmpWd].forEach((slot, h) => {
          if (!slot || !hourly[h]) return;
          hourly[h][0] += slot[0] || 0;
          hourly[h][1] += slot[1] || 0;
          hourly[h][2] += slot[2] || 0;
        });
      });
      const cur = hourly[hr] || [0, 0, 0];
      return { hourly, op: cur[0], ot: cur[1], ds: cur[2] };
    };

    // 1. Ensisijainen: kuukausi + viikonpäivä + tunti (n >= 30)
    const season = MONTH_TO_SEASON[month];
    const seasonMonths = MONTH_TO_SEASON
      .map((s, idx) => (s === season ? idx : -1))
      .filter((idx) => idx !== -1);

    let chosen = null;
    if (Array.isArray(data.monthWeekdayHourly)) {
      const mRes = sumMwh([month]);
      if (mRes.op >= 30) {
        chosen = { ...mRes, level: "month", label: `${MONTH_LABELS_GEN[month]} ${wdShort}` };
      } else {
        // 2. Varaportaikko: vuodenaika (3 kk) + viikonpäivä + tunti (n >= 30)
        const sRes = sumMwh(seasonMonths);
        if (sRes.op >= 30) {
          chosen = { ...sRes, level: "season", label: `${SEASON_LABELS_GEN[season]} ${wdShort}` };
        }
      }
    }

    // 3. Viimeinen varaportaikko: kaikki kuukaudet yhdessä (viikonpäivä + tunti)
    if (!chosen) {
      const aRes = sumAllMonths();
      chosen = { ...aRes, level: "all", label: wdShort };
    }

    const baseMeta = {
      wd: cmpWd,
      realWd,
      hr,
      month,
      isHoliday,
      level: chosen.level,
      label: chosen.label,
      histOp: chosen.op,
      yearRange,
      hourly: chosen.hourly,
    };

    if (chosen.op < 20) {
      return { ...baseMeta, histPct: null, histAvgDelay: null };
    }
    return {
      ...baseMeta,
      histPct: (chosen.ot / chosen.op) * 100,
      histAvgDelay: chosen.ds / chosen.op,
    };
  }

  async function refreshLiveDashboard() {
    try {
      const [trains, locs, messages] = await Promise.all([
        apiGet("/live-trains"),
        apiGet("/train-locations/latest").catch(() => []),
        apiGet("/passenger-information/active").catch(() => []),
        loadStations().catch(() => []),
        loadCauseMetadata().catch(() => {}),
      ]);
      state.liveTrains = Array.isArray(trains) ? trains : [];
      indexLocations(locs);
      indexMessages(messages);
      if (!state.statsData) {
        ensureStatsData().then(() => {
          if (state.activeTab === "tilanne") renderLiveDashboard();
        });
      }
      renderLiveDashboard();
      if (state.activeTab === "junat") renderAdvancedSearch();
    } catch (e) {
      $("liveTitle").textContent = "Yhteysvirhe Digitraffic-rajapintaan";
      $("liveText").textContent = "Reaaliaikaisia junatietoja ei saatu haettua. Yritetään uudelleen automaattisesti.";
    }
  }

  function renderKpi(label, value, sub, deltaText, deltaCls) {
    return el("div", { class: "kpi" }, [
      el("b", { text: value }),
      el("span", { text: label }),
      deltaText ? el("span", { class: `delta${deltaCls ? ` ${deltaCls}` : ""}`, text: deltaText }) : null,
      sub ? el("span", { class: "delta", text: sub }) : null,
    ]);
  }

  function renderLiveDashboard() {
    const scoped = scopedLiveTrains();
    const active = scoped.filter((t) => !t.cancelled);
    const cancelled = scoped.filter((t) => t.cancelled);
    const delays = active.map(currentTrainDelay);
    const delayed = active.filter((t) => currentTrainDelay(t) > 5);
    const severe15 = active.filter((t) => currentTrainDelay(t) > 15);
    const onTimeCount = active.length - delayed.length;
    const punctualityPct = active.length ? (onTimeCount / active.length) * 100 : null;
    const avgDelay = active.length ? delays.reduce((s, d) => s + d, 0) / active.length : 0;
    const medianDelay = active.length ? computeMedian(delays) : 0;
    const scopeName = scopeLabelFi(state.liveScope);

    const baseline = computeNormBaseline(state.liveScope);
    const diffPct =
      baseline && baseline.histPct !== null && punctualityPct !== null
        ? punctualityPct - baseline.histPct
        : null;

    $("liveEyebrow").textContent = `Suomen rataverkko · ${scopeName} · Live`;
    $("liveTitle").textContent = `${fmtNum(active.length)} junaa liikkeessä${state.liveScope ? ` (${scopeName.toLowerCase()})` : ""}`;
    if (!active.length) {
      $("liveText").textContent = "Ei aktiivisia junia valitussa liikenneluokassa juuri nyt.";
    } else if (delayed.length > 0) {
      $("liveText").textContent =
        `Täsmällisyys (≤ 5 min) on ${fmtPct(punctualityPct)}. ${fmtNum(delayed.length)} junaa on yli 5 minuuttia myöhässä` +
        (severe15.length ? ` ja ${fmtNum(severe15.length)} yli 15 minuuttia.` : ".") +
        (cancelled.length ? ` Peruttuja vuoroja on ${fmtNum(cancelled.length)}.` : "");
    } else {
      $("liveText").textContent = `Kaikki ${fmtNum(active.length)} liikkeessä olevaa junaa kulkevat aikataulussa (≤ 5 min).`;
    }
    $("liveMeta").textContent = state.lastLiveAt ? `Haettu klo ${fmtTime(state.lastLiveAt.toISOString())}` : "";

    const normNote = $("liveNormNote");
    if (normNote) {
      if (baseline && baseline.histPct !== null && punctualityPct !== null) {
        const sign = diffPct >= 0 ? "+" : "−";
        const holidayTag = baseline.isHoliday ? ", arkipyhä" : "";
        const sampleMeta = baseline.yearRange
          ? `n = ${fmtNum(baseline.histOp)}, ${baseline.yearRange}`
          : `n = ${fmtNum(baseline.histOp)}`;
        normNote.textContent =
          `Normaali ${baseline.label} klo ${String(baseline.hr).padStart(2, "0")} (${scopeName}${holidayTag}): ${fmtPct(baseline.histPct)} ajoissa · ` +
          `ero nyt ${sign}${Math.abs(diffPct).toLocaleString("fi-FI", { maximumFractionDigits: 1 })} %-yks. (${sampleMeta})`;
        normNote.hidden = false;
      } else {
        normNote.textContent = "";
        normNote.hidden = true;
      }
    }

    // 6 KPI-korttia
    const kpis = $("liveKpis");
    clear(kpis);
    const ldCnt = active.filter((t) => t.trainCategory === "Long-distance").length;
    const cmCnt = active.filter((t) => t.trainCategory === "Commuter").length;
    const cgCnt = active.filter((t) => t.trainCategory === "Cargo").length;
    const activeSub = !state.liveScope
      ? `Kauko ${fmtNum(ldCnt)} · Lähi ${fmtNum(cmCnt)} · Tavara ${fmtNum(cgCnt)}`
      : `${scopeName}`;

    kpis.appendChild(renderKpi("Liikkeessä nyt", fmtNum(active.length), activeSub));
    kpis.appendChild(
      renderKpi(
        "Täsmällisyys (≤ 5 min)",
        punctualityPct !== null ? fmtPct(punctualityPct) : "–",
        baseline && baseline.histPct !== null ? `Norm. ${fmtPct(baseline.histPct)}` : "Ei vertailutietoa",
        diffPct !== null ? `${diffPct >= 0 ? "+" : "−"}${Math.abs(diffPct).toLocaleString("fi-FI", { maximumFractionDigits: 1 })} %-yks.` : "",
        diffPct !== null ? (diffPct >= -1 ? "good" : "bad") : ""
      )
    );
    kpis.appendChild(
      renderKpi(
        "Myöhässä (> 5 min)",
        fmtNum(delayed.length),
        severe15.length ? `> 15 min: ${fmtNum(severe15.length)}` : "Ei > 15 min viiveitä",
        active.length ? fmtPct((delayed.length / active.length) * 100) : ""
      )
    );
    kpis.appendChild(
      renderKpi(
        "Keskiviive nyt",
        `${avgDelay.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} min`,
        `Mediaani ${medianDelay.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} min`
      )
    );
    kpis.appendChild(
      renderKpi(
        "Perutut",
        fmtNum(cancelled.length),
        scoped.length ? `${fmtPct((cancelled.length / scoped.length) * 100)} listatuista` : "–"
      )
    );

    const worstEntry = active
      .map((t) => ({ train: t, delay: currentTrainDelay(t) }))
      .sort((a, b) => b.delay - a.delay)[0];
    if (worstEntry && worstEntry.delay > 5) {
      kpis.appendChild(
        renderKpi("Pahin viive nyt", `+${worstEntry.delay} min`, trainTitle(worstEntry.train))
      );
    } else {
      const fastest = active
        .map((t) => ({ train: t, loc: state.locationsByTrain.get(t.trainNumber) }))
        .filter((x) => x.loc && typeof x.loc.speed === "number")
        .sort((a, b) => b.loc.speed - a.loc.speed)[0];
      kpis.appendChild(
        fastest
          ? renderKpi("Nopein juna", `${fastest.loc.speed} km/h`, trainTitle(fastest.train))
          : renderKpi("Pahin viive nyt", worstEntry ? `+${worstEntry.delay} min` : "0 min", worstEntry ? trainTitle(worstEntry.train) : "–")
      );
    }

    // Teemakohtaiset 2 rinnakkaista paneelia
    renderLiveThemeGrid(active, cancelled, baseline);

    // Kompakti suosikkirivi
    const favSt = readStorageList(FAV_STATIONS_KEY);
    const favTr = readStorageList(FAV_TRAINS_KEY);
    const favSec = $("liveFavSection");
    if (favSt.length || favTr.length) {
      favSec.hidden = false;
      const stGroup = $("liveFavStationsGroup");
      const trGroup = $("liveFavTrainsGroup");
      const stWrap = $("liveFavStations");
      const trWrap = $("liveFavTrains");
      clear(stWrap);
      clear(trWrap);
      stGroup.hidden = !favSt.length;
      trGroup.hidden = !favTr.length;
      favSt.forEach((code) => {
        stWrap.appendChild(el("button", { class: "chip", type: "button", text: stationLabel(code), on: { click: () => openStationBoard(code) } }));
      });
      favTr.forEach((num) => {
        trWrap.appendChild(el("button", { class: "chip", type: "button", text: `Juna ${num}`, on: { click: () => openTrainDetails(num, todayIso()) } }));
      });
    } else {
      favSec.hidden = true;
    }

    renderLiveTable();
  }

  function renderLiveThemeGrid(active, cancelled, baseline) {
    const grid = $("liveThemeGrid");
    const themeMeta = $("liveThemeMeta");
    if (!grid) return;
    clear(grid);
    const scopeName = scopeLabelFi(state.liveScope);

    const makePanel = (title, eyebrow) => {
      const body = el("div");
      const panel = el("div", { class: "panel" }, [
        el("header", null, [el("h2", { text: title }), eyebrow ? el("span", { class: "eyebrow", text: eyebrow }) : null]),
        body,
      ]);
      grid.appendChild(panel);
      return body;
    };

    if (state.liveTheme === "delays") {
      if (themeMeta) themeMeta.textContent = `${scopeName} · viiveet ja luokkavertailu`;
      // Vasen paneeli: Top 10 myöhästymiset juuri nyt
      const left = makePanel("Suurimmat myöhästymiset juuri nyt", "Top 10");
      const listEl = el("div", { class: "tp-bars-list" });
      const top = active
        .map((t) => ({ train: t, delay: currentTrainDelay(t), maxD: maxTrainDelay(t) }))
        .filter((x) => x.delay > 0)
        .sort((a, b) => b.delay - a.delay)
        .slice(0, 10);
      if (!top.length) {
        listEl.appendChild(el("div", { class: "muted", text: "Ei merkittäviä viiveitä juuri nyt." }));
      } else {
        const maxVal = top[0].delay || 1;
        top.forEach((x) => {
          const r = trainRouteCodes(x.train);
          const cls = x.delay > 30 ? "is-severe" : x.delay > 15 ? "is-late" : x.delay > 5 ? "is-warn" : "is-ok";
          const fill = el("div", { class: `tp-bar-fill ${cls}` });
          fill.style.setProperty("width", `${Math.max(4, (x.delay / maxVal) * 100)}%`);
          const valText = x.maxD > x.delay ? `+${x.delay} min (max +${x.maxD})` : `+${x.delay} min`;
          const notice = trainNoticePill(x.train);
          listEl.appendChild(
            el("div", { class: "tp-bar-row tp-bar-row-rich" }, [
              el("div", { class: "tp-bar-meta-wrap" }, [
                el("div", { class: "tp-bar-row-head" }, [
                  el("button", {
                    class: "tp-train-link tp-bar-label-btn",
                    type: "button",
                    text: trainTitle(x.train),
                    on: { click: () => openTrainDetails(x.train.trainNumber, x.train.departureDate) },
                  }),
                  notice,
                ]),
                el("span", { class: "tp-bar-meta-sub", text: `${stationName(r.origin)} → ${stationName(r.dest)}` }),
              ]),
              el("div", { class: "tp-bar-track" }, fill),
              el("span", { class: "tp-bar-val", text: valText }),
            ])
          );
        });
      }
      left.appendChild(listEl);

      // Oikea paneeli: Viivejakauma & luokkavertailu nyt
      const right = makePanel("Viivejakauma & luokkavertailu nyt", `${fmtNum(active.length)} liikkeessä`);
      const bucketCounts = [0, 0, 0, 0, 0];
      active.forEach((t) => {
        const d = currentTrainDelay(t);
        if (d <= 5) bucketCounts[0]++;
        else if (d <= 15) bucketCounts[1]++;
        else if (d <= 30) bucketCounts[2]++;
        else if (d <= 60) bucketCounts[3]++;
        else bucketCounts[4]++;
      });
      const bTotal = Math.max(1, active.length + cancelled.length);
      const bWrap = el("div", { class: "tp-bars-list" });
      BUCKET_META.forEach((b, i) => {
        const cnt = bucketCounts[i];
        const fill = el("div", { class: `tp-bar-fill ${b.cls}` });
        fill.style.setProperty("width", `${cnt ? Math.max(3, (cnt / bTotal) * 100) : 0}%`);
        bWrap.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("span", { class: "tp-bar-label", text: b.label }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: `${fmtNum(cnt)} (${fmtPct((cnt / bTotal) * 100)})` }),
          ])
        );
      });
      if (cancelled.length > 0) {
        const fill = el("div", { class: "tp-bar-fill is-severe" });
        fill.style.setProperty("width", `${Math.max(3, (cancelled.length / bTotal) * 100)}%`);
        bWrap.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("span", { class: "tp-bar-label", text: "Perutut" }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: `${fmtNum(cancelled.length)} (${fmtPct((cancelled.length / bTotal) * 100)})` }),
          ])
        );
      }
      right.appendChild(bWrap);

      if (!state.liveScope) {
        const sub = el("div", { class: "tp-sub-section" }, [
          el("h3", { class: "tp-sub-section-title", text: "Täsmällisyys liikenneluokittain (≤ 5 min)" }),
        ]);
        const cList = el("div", { class: "tp-bars-list" });
        CORE_CATEGORIES.forEach((cat) => {
          const subset = active.filter((t) => t.trainCategory === cat);
          const ot = subset.filter((t) => currentTrainDelay(t) <= 5).length;
          const pct = subset.length ? (ot / subset.length) * 100 : 0;
          const cls = cat === "Cargo" ? "is-cargo" : pct >= 85 ? "is-ok" : pct >= 70 ? "is-warn" : "is-late";
          const fill = el("div", { class: `tp-bar-fill ${cls}` });
          fill.style.setProperty("width", `${subset.length ? Math.max(3, pct) : 0}%`);
          cList.appendChild(
            el("div", { class: "tp-bar-row" }, [
              el("span", { class: "tp-bar-label", text: CAT_LABELS[cat] || cat }),
              el("div", { class: "tp-bar-track" }, fill),
              el("span", { class: "tp-bar-val", text: subset.length ? `${fmtPct(pct)} (${fmtNum(subset.length)})` : "–" }),
            ])
          );
        });
        sub.appendChild(cList);
        right.appendChild(sub);
      }
      return;
    }

    if (state.liveTheme === "traffic") {
      const gpsMatched = active
        .map((t) => ({ train: t, loc: state.locationsByTrain.get(t.trainNumber) }))
        .filter((x) => x.loc && typeof x.loc.speed === "number");
      const movingGps = gpsMatched.filter((x) => x.loc.speed > 0);
      const avgSpeed = movingGps.length
        ? Math.round(movingGps.reduce((s, x) => s + x.loc.speed, 0) / movingGps.length)
        : 0;
      if (themeMeta) {
        themeMeta.textContent = `${fmtNum(gpsMatched.length)} GPS-seurannassa · keskinopeus ${avgSpeed} km/h`;
      }

      // Vasen paneeli: Nopeimmat junat juuri nyt (Top 10)
      const left = makePanel("Nopeimmat junat juuri nyt", "GPS · Top 10");
      const listEl = el("div", { class: "tp-bars-list" });
      const topSpeed = movingGps.slice().sort((a, b) => b.loc.speed - a.loc.speed).slice(0, 10);
      if (!topSpeed.length) {
        listEl.appendChild(el("div", { class: "muted", text: "GPS-nopeustietoja ei ole saatavilla juuri nyt." }));
      } else {
        const maxSpd = Math.max(100, topSpeed[0].loc.speed);
        topSpeed.forEach((x) => {
          const r = trainRouteCodes(x.train);
          const fill = el("div", { class: `tp-bar-fill ${isCargoTrain(x.train) ? "is-cargo" : "is-ok"}` });
          fill.style.setProperty("width", `${Math.max(4, (x.loc.speed / maxSpd) * 100)}%`);
          listEl.appendChild(
            el("div", { class: "tp-bar-row tp-bar-row-rich" }, [
              el("div", { class: "tp-bar-meta-wrap" }, [
                el("button", {
                  class: "tp-train-link tp-bar-label-btn",
                  type: "button",
                  text: trainTitle(x.train),
                  on: { click: () => openTrainDetails(x.train.trainNumber, x.train.departureDate) },
                }),
                el("span", { class: "tp-bar-meta-sub", text: `${stationName(r.origin)} → ${stationName(r.dest)}` }),
              ]),
              el("div", { class: "tp-bar-track" }, fill),
              el("span", { class: "tp-bar-val", text: `${x.loc.speed} km/h` }),
            ])
          );
        });
      }
      left.appendChild(listEl);

      // Oikea paneeli: Liikenne luokittain & operaattoreittain
      const right = makePanel("Aktiivinen liikenne luokittain & operaattoreittain", scopeName);
      const catCounts = new Map();
      const opCounts = new Map();
      active.forEach((t) => {
        catCounts.set(t.trainCategory, (catCounts.get(t.trainCategory) || 0) + 1);
        const op = t.operatorShortCode || "muu";
        opCounts.set(op, (opCounts.get(op) || 0) + 1);
      });
      const total = Math.max(1, active.length);
      const cList = el("div", { class: "tp-bars-list" });
      CORE_CATEGORIES.forEach((cat) => {
        const cnt = catCounts.get(cat) || 0;
        if (state.liveScope && state.liveScope !== cat) return;
        const fill = el("div", { class: `tp-bar-fill ${cat === "Cargo" ? "is-cargo" : cat === "Commuter" ? "is-ma" : "is-ok"}` });
        fill.style.setProperty("width", `${cnt ? Math.max(3, (cnt / total) * 100) : 0}%`);
        cList.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("span", { class: "tp-bar-label", text: CAT_LABELS[cat] || cat }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: `${fmtNum(cnt)} (${fmtPct((cnt / total) * 100)})` }),
          ])
        );
      });
      right.appendChild(cList);

      const opSec = el("div", { class: "tp-sub-section" }, [
        el("h3", { class: "tp-sub-section-title", text: "Operaattorit nyt" }),
      ]);
      const opList = el("div", { class: "tp-bars-list" });
      const opSorted = Array.from(opCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 8);
      const opMax = opSorted.length ? opSorted[0][1] : 1;
      opSorted.forEach(([op, cnt]) => {
        const fill = el("div", { class: "tp-bar-fill" });
        fill.style.setProperty("width", `${Math.max(4, (cnt / opMax) * 100)}%`);
        opList.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("span", { class: "tp-bar-label", text: op.toUpperCase() }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: fmtNum(cnt) }),
          ])
        );
      });
      opSec.appendChild(opList);
      right.appendChild(opSec);
      return;
    }

    // Teema: history (Vertailu historiaan)
    if (themeMeta) {
      themeMeta.textContent = baseline
        ? `${baseline.label}${baseline.isHoliday ? " (arkipyhä)" : ""} · historiallinen tuntiprofiili vs. nyt`
        : "Haetaan historiadataa…";
    }
    const left = makePanel(
      baseline ? `Tuntiprofiili (${baseline.label}) · ${scopeName}` : "Tuntiprofiili",
      "Täsmällisyys % (00–23)"
    );
    if (baseline && baseline.hourly.some((s) => s[0] > 0)) {
      const w = 640;
      const h = 230;
      const padL = 38;
      const padR = 14;
      const padT = 16;
      const padB = 28;
      const iw = w - padL - padR;
      const ih = h - padT - padB;
      const svg = svgEl("svg", { class: "tp-svg", viewBox: `0 0 ${w} ${h}` });
      [50, 75, 100].forEach((val) => {
        const y = padT + ((100 - val) / 100) * ih;
        svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: padL, y1: y, x2: w - padR, y2: y }));
        svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: padL - 6, y: y + 4, "text-anchor": "end" }, [document.createTextNode(`${val}%`)]));
      });
      const bw = iw / 24;
      baseline.hourly.forEach((slot, hr) => {
        const op = slot[0] || 0;
        const pct = op ? (slot[1] / op) * 100 : 0;
        const bh = (pct / 100) * ih;
        const x = padL + hr * bw + 2;
        const y = padT + ih - bh;
        const isNow = hr === baseline.hr;
        const cls = isNow ? "tp-svg-bar is-now" : pct < 75 ? "tp-svg-bar is-late" : pct < 85 ? "tp-svg-bar is-warn" : "tp-svg-bar is-ok";
        const rect = svgEl("rect", { class: cls, x, y, width: Math.max(4, bw - 4), height: Math.max(0, bh), rx: 2 });
        rect.addEventListener("mousemove", (ev) => showTooltip(ev, [
          `${baseline.label} klo ${String(hr).padStart(2, "0")}${isNow ? " (nyt)" : ""}`,
          op ? `Täsmällisyys: ${fmtPct(pct)}` : "Ei dataa",
          op ? `Junia: ${fmtNum(op)}` : "",
        ].filter(Boolean)));
        rect.addEventListener("mouseleave", hideTooltip);
        svg.appendChild(rect);
        if (hr % 3 === 0 || isNow) {
          svg.appendChild(svgEl("text", { class: "tp-svg-axis", x: x + (bw - 4) / 2, y: h - 8, "text-anchor": "middle" }, [document.createTextNode(String(hr).padStart(2, "0"))]));
        }
      });
      if (active.length) {
        const livePct = (active.filter((t) => currentTrainDelay(t) <= 5).length / active.length) * 100;
        const ly = padT + ((100 - livePct) / 100) * ih;
        svg.appendChild(svgEl("line", { class: "tp-svg-line is-live-ref", x1: padL, y1: ly, x2: w - padR, y2: ly }));
      }
      left.appendChild(svg);
      left.appendChild(el("div", { class: "legend" }, [
        el("span", { class: "tp-leg-item" }, [el("i", { class: "tp-leg-dot is-ma" }), document.createTextNode("Nykyinen tunti")]),
        el("span", { class: "tp-leg-item" }, [el("i", { class: "tp-leg-dot is-ok" }), document.createTextNode("Katkoviiva = live-täsmällisyys nyt")]),
      ]));
    } else {
      left.appendChild(el("div", { class: "muted", text: "Historiallista tuntiprofiilia (data/stats.json) ei ole vielä saatavilla." }));
    }

    // Oikea paneeli: Yleisimmät viivesyyt juuri nyt
    const right = makePanel("Yleisimmät viivesyyt juuri nyt", "Aktiiviset junat");
    const causeCounts = new Map();
    active.forEach((t) => {
      if (currentTrainDelay(t) <= 5) return;
      const seenForTrain = new Set();
      (t.timeTableRows || []).forEach((r) => {
        (r.causes || []).forEach((c) => {
          if (!c || typeof c !== "object") return;
          const detId = c.detailedCategoryCodeId != null ? String(c.detailedCategoryCodeId) : "";
          const catId = c.categoryCodeId != null ? String(c.categoryCodeId) : "";
          const lbl =
            (detId && state.detailedCauseMap.get(detId)) ||
            (catId && state.causeMap.get(catId)) ||
            (c.categoryCode ? String(c.categoryCode) : "");
          if (lbl && !seenForTrain.has(lbl)) {
            seenForTrain.add(lbl);
            causeCounts.set(lbl, (causeCounts.get(lbl) || 0) + 1);
          }
        });
      });
    });
    const cList = el("div", { class: "tp-bars-list" });
    const cSorted = Array.from(causeCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10);
    if (!cSorted.length) {
      cList.appendChild(el("div", { class: "muted", text: "Myöhässä oleville junille ei ole kirjattu viivesyitä juuri nyt." }));
    } else {
      const maxC = cSorted[0][1] || 1;
      cSorted.forEach(([lbl, cnt]) => {
        const fill = el("div", { class: "tp-bar-fill is-warn" });
        fill.style.setProperty("width", `${Math.max(4, (cnt / maxC) * 100)}%`);
        cList.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("span", { class: "tp-bar-label", text: lbl, title: lbl }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: `${fmtNum(cnt)} junaa` }),
          ])
        );
      });
    }
    right.appendChild(cList);
  }

  function renderLiveTable() {
    let rows = scopedLiveTrains();
    if (state.liveTableStatus === "ALL") rows = rows.filter((t) => !t.cancelled);
    else if (state.liveTableStatus === "DELAYED") rows = rows.filter((t) => !t.cancelled && currentTrainDelay(t) > 5);
    else if (state.liveTableStatus === "CANCELLED") rows = rows.filter((t) => t.cancelled);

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
      const nextR = nextStationRow(t);
      const nextText = nextR
        ? `${stationName(nextR.stationShortCode)} ${fmtTime(nextR.liveEstimateTime || nextR.scheduledTime)}`
        : "–";
      const delayText = t.cancelled ? "–" : maxD > d ? `+${d} min (max +${maxD})` : d > 0 ? `+${d} min` : "0 min";
      const trainCell = el("td", null, el("div", { class: "tp-table-train-cell" }, [
        el("button", { class: "tp-train-link", type: "button", text: trainTitle(t), on: { click: () => openTrainDetails(t.trainNumber, t.departureDate) } }),
        trainNoticePill(t),
      ]));
      body.appendChild(
        el("tr", { class: t.cancelled ? "is-cancelled" : "" }, [
          trainCell,
          el("td", { text: CAT_LABELS[t.trainCategory] || t.trainCategory }),
          el("td", { text: `${stationName(r.origin)} → ${stationName(r.dest)}` }),
          el("td", { class: "tp-next-cell", text: t.cancelled ? "–" : nextText }),
          el("td", { class: "mono", text: delayText }),
          el("td", null, delayBadge(d, t.cancelled)),
        ])
      );
    });
    if (!rows.length) {
      body.appendChild(el("tr", null, el("td", { colspan: "6", class: "muted", text: "Ei junia valitulla suodattimella." })));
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
            el("td", null, el("div", { class: "tp-table-train-cell" }, [
              el("button", { class: "tp-train-link", type: "button", text: trainTitle(item.train), on: { click: () => openTrainDetails(item.train.trainNumber, item.train.departureDate) } }),
              trainNoticePill(item.train),
            ])),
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
    const msgs = getTrainMessages(loc.trainNumber, loc.departureDate);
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
      msgs.length
        ? el("div", {
            class: msgs[0].kind === "disruption" ? "tp-popup-notice" : "tp-popup-notice is-info",
            text: msgs[0].text.length > 140 ? `${msgs[0].text.slice(0, 140)}…` : msgs[0].text,
          })
        : null,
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
          el("button", {
            class: "chip",
            type: "button",
            text: `Juna ${num}`,
            on: { click: () => openTrainDetails(num, $("trainDateInput").value || todayIso(), { fromBaseSearch: true }) },
          })
        );
      });
    }
    const activeNum = state.selectedTrainNum || (state.selectedTrain ? state.selectedTrain.trainNumber : null);
    const isFav = activeNum !== null && favs.includes(Number(activeNum));
    const label = isFav ? "Poista suosikeista" : "Lisää suosikkeihin";
    const btn = $("trainFavBtn");
    if (btn) {
      btn.hidden = activeNum === null;
      btn.textContent = label;
    }
    const focusBtn = $("trainFocusFavBtn");
    if (focusBtn) {
      focusBtn.hidden = activeNum === null;
      focusBtn.textContent = label;
      focusBtn.setAttribute("aria-pressed", String(isFav));
    }
  }

  function toggleSelectedTrainFav() {
    const activeNum = state.selectedTrainNum || (state.selectedTrain ? state.selectedTrain.trainNumber : null);
    if (activeNum === null) return;
    const num = Number(activeNum);
    const favs = readStorageList(FAV_TRAINS_KEY);
    const next = favs.includes(num) ? favs.filter((x) => x !== num) : [...favs, num];
    writeStorageList(FAV_TRAINS_KEY, next);
    renderTrainFavs();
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

  function destroyTrainMiniMap() {
    if (state.trainMiniMap) {
      try {
        state.trainMiniMap.remove();
      } catch (e) {}
    }
    state.trainMiniMap = null;
    state.trainMiniMapLayers = null;
    state.trainMiniMapMarker = null;
    state.trainMiniMapFor = null;
  }

  function findNearestStation(lat, lon) {
    let best = null;
    let bestDist = Infinity;
    for (let i = 0; i < state.stations.length; i++) {
      const s = state.stations[i];
      if (typeof s.latitude !== "number" || typeof s.longitude !== "number") continue;
      const d = haversineMeters(lat, lon, s.latitude, s.longitude);
      if (d < bestDist) {
        bestDist = d;
        best = s;
      }
    }
    if (!best) return null;
    return { station: best, distKm: bestDist / 1000 };
  }

  function computeTrainProgress(train) {
    const rows = train.timeTableRows || [];
    const stops = rows.filter((r) => r.trainStopping || r.commercialStop);
    const seq = stops.length ? stops : rows;
    const originRow = seq[0] || null;
    const destRow = seq[seq.length - 1] || null;

    let lastActual = null;
    let nextStop = null;
    let passedCount = 0;
    seq.forEach((r) => {
      if (r.actualTime) {
        lastActual = r;
        passedCount++;
      } else if (!nextStop && !r.cancelled) {
        nextStop = r;
      }
    });

    const totalCount = Math.max(1, seq.length);
    const startMs = originRow ? new Date(originRow.actualTime || originRow.scheduledTime).getTime() : NaN;
    const endMs = destRow ? new Date(destRow.actualTime || destRow.liveEstimateTime || destRow.scheduledTime).getTime() : NaN;
    const durationMin = !Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs > startMs
      ? Math.round((endMs - startMs) / 60000)
      : null;

    const isDone = Boolean(destRow && destRow.actualTime);
    const isUpcoming = !train.cancelled && !train.runningCurrently && !isDone && passedCount === 0;
    let pct = 0;
    if (isDone) pct = 100;
    else if (train.cancelled || isUpcoming) pct = 0;
    else if (seq.length > 1) pct = Math.min(98, Math.max(4, Math.round((passedCount / totalCount) * 100)));

    let statusLabel = "Aikataulun mukaan";
    let statusClass = "is-upcoming";
    if (train.cancelled) {
      statusLabel = "Peruttu";
      statusClass = "is-severe";
    } else if (train.runningCurrently) {
      statusLabel = "Liikkeessä";
      statusClass = "is-live";
    } else if (isDone) {
      statusLabel = "Saapunut määräasemalle";
      statusClass = "is-done";
    } else if (isUpcoming) {
      statusLabel = "Ei vielä lähtenyt";
      statusClass = "is-upcoming";
    }

    return {
      pct,
      originRow,
      destRow,
      lastActualRow: lastActual,
      nextStopRow: nextStop,
      durationMin,
      isDone,
      isUpcoming,
      statusLabel,
      statusClass,
    };
  }

  function formatDuration(mins) {
    if (mins == null || !Number.isFinite(mins) || mins <= 0) return "–";
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return h > 0 ? `${h} t ${m} min` : `${m} min`;
  }

  function syncMiniMapTheme() {
    if (!state.trainMiniMap || !state.trainMiniMapLayers) return;
    const isDark = isSiteDark();
    const { baseLight, baseDark } = state.trainMiniMapLayers;
    if (isDark) {
      if (state.trainMiniMap.hasLayer(baseLight)) state.trainMiniMap.removeLayer(baseLight);
      if (!state.trainMiniMap.hasLayer(baseDark)) baseDark.addTo(state.trainMiniMap);
    } else {
      if (state.trainMiniMap.hasLayer(baseDark)) state.trainMiniMap.removeLayer(baseDark);
      if (!state.trainMiniMap.hasLayer(baseLight)) baseLight.addTo(state.trainMiniMap);
    }
  }

  function renderTrainMiniMap(container, loc, train) {
    if (!container || !loc || !loc.location || !Array.isArray(loc.location.coordinates) || typeof window.L === "undefined") {
      return;
    }
    const L = window.L;
    const [lon, lat] = loc.location.coordinates;
    const delay = currentTrainDelay(train);
    const isCargo = isCargoTrain(train);
    const bearing = computeTrainBearing(loc, train, lat, lon);
    state.prevLocations.set(loc.trainNumber, { lat, lon, bearing });
    const icon = L.divIcon({
      className: "tp-train-icon",
      html: createTrainMarkerNode(delay, bearing, isCargo, true),
      iconSize: [32, 32],
      iconAnchor: [16, 16],
      popupAnchor: [0, -14],
    });
    const key = `${train.trainNumber}|${train.departureDate}`;

    if (state.trainMiniMap && state.trainMiniMapFor === key && state.trainMiniMap.getContainer() === container) {
      if (state.trainMiniMapMarker) {
        state.trainMiniMapMarker.setLatLng([lat, lon]);
        state.trainMiniMapMarker.setIcon(icon);
      }
      state.trainMiniMap.panTo([lat, lon], { animate: true });
      return;
    }

    destroyTrainMiniMap();
    const map = L.map(container, {
      center: [lat, lon],
      zoom: 10,
      zoomControl: false,
      preferCanvas: true,
    });
    const baseLight = L.layerGroup([
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
        attribution: "&copy; Esri, &copy; OpenStreetMap",
        maxNativeZoom: 16,
        maxZoom: 18,
      }),
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
        maxNativeZoom: 16,
        maxZoom: 18,
      }),
    ]);
    const baseDark = L.layerGroup([
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
        attribution: "&copy; Esri, &copy; OpenStreetMap",
        maxNativeZoom: 16,
        maxZoom: 18,
      }),
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
        maxNativeZoom: 16,
        maxZoom: 18,
      }),
    ]);
    L.tileLayer("https://{s}.tiles.openrailwaymap.org/standard/{z}/{x}/{y}.png", {
      maxZoom: 19,
      opacity: 0.6,
      referrerPolicy: "strict-origin-when-cross-origin",
    }).addTo(map);
    L.control.zoom({ position: "bottomright" }).addTo(map);

    const marker = L.marker([lat, lon], { icon }).addTo(map);
    state.trainMiniMap = map;
    state.trainMiniMapLayers = { baseLight, baseDark };
    state.trainMiniMapMarker = marker;
    state.trainMiniMapFor = key;
    syncMiniMapTheme();
    setTimeout(() => {
      if (state.trainMiniMap === map) map.invalidateSize();
    }, 60);
  }

  function renderTrainTimetableRows(train) {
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
  }

  function renderTrainHeroCard(train, comp, loc, dateStr, preserveMiniMap) {
    const head = $("trainHeaderCard");
    const route = trainRouteCodes(train);
    const delay = currentTrainDelay(train);
    const peak = maxTrainDelay(train);
    const prog = computeTrainProgress(train);
    const hasGps = Boolean(loc && loc.location && Array.isArray(loc.location.coordinates) && loc.location.coordinates.length >= 2);
    const lat = hasGps ? loc.location.coordinates[1] : null;
    const lon = hasGps ? loc.location.coordinates[0] : null;
    const speed = hasGps && typeof loc.speed === "number" ? loc.speed : null;

    const sections = comp && Array.isArray(comp.journeySections) ? comp.journeySections : [];
    const firstSec = sections[0] || null;
    const maxSpeed = firstSec && firstSec.maximumSpeed ? firstSec.maximumSpeed : null;
    const totalLen = firstSec && firstSec.totalLength ? firstSec.totalLength : null;
    let wagonCount = 0;
    const amenities = new Set();
    sections.forEach((sec) => {
      (sec.wagons || []).forEach((w) => {
        wagonCount++;
        if (w.catering) amenities.add("Ravintola");
        if (w.disabled) amenities.add("Esteetön");
        if (w.pet) amenities.add("Lemmikki");
      });
    });

    const delayValCls = train.cancelled || delay > 30 ? "is-severe" : delay > 15 ? "is-late" : delay > 5 ? "is-warn" : "is-ok";
    const fillMod = delay > 30 ? " is-severe" : delay > 15 ? " is-late" : delay > 5 ? " is-warn" : prog.isDone ? " is-done" : "";

    let mainCause = "";
    (train.timeTableRows || []).forEach((r) => {
      if (!mainCause) mainCause = formatRowCauses(r);
    });

    // Otsikkorivi
    const headRow = el("div", { class: "tp-train-card-head" }, [
      el("div", { class: "tp-train-card-title-wrap" }, [
        el("div", { class: "eyebrow", text: `${CAT_LABELS[train.trainCategory] || train.trainCategory} · ${(train.operatorShortCode || "").toUpperCase()} · ${train.departureDate}` }),
        el("h2", { id: "trainFocusHeading", tabindex: "-1", text: `${trainTitle(train)}: ${stationName(route.origin)} → ${stationName(route.dest)}` }),
        el("div", { class: "tp-train-card-badges" }, [
          el("span", { class: `tp-badge ${prog.statusClass}`, text: prog.statusLabel }),
          delayBadge(delay, train.cancelled),
        ]),
      ]),
      dateStr === todayIso() && hasGps
        ? el("div", { class: "tp-train-head-actions" }, [
            el("button", { class: "btn btn-sm", type: "button", text: "Näytä kartalla", on: { click: () => openTrainOnMap(train.trainNumber) } }),
          ])
        : null,
    ]);

    // Visuaalinen reittijana
    const depTime = prog.originRow ? fmtTime(prog.originRow.actualTime || prog.originRow.liveEstimateTime || prog.originRow.scheduledTime) : "–";
    const arrTime = prog.destRow ? fmtTime(prog.destRow.actualTime || prog.destRow.liveEstimateTime || prog.destRow.scheduledTime) : "–";
    const fill = el("div", { class: `tp-route-fill${fillMod}` });
    fill.style.setProperty("--pct", `${prog.pct}%`);
    const dot = prog.pct > 0 && prog.pct < 100 ? el("div", { class: `tp-route-dot${fillMod}` }) : null;
    if (dot) dot.style.setProperty("--pct", `${prog.pct}%`);
    const midText = train.cancelled
      ? "Vuoro peruttu"
      : prog.isDone
        ? "Matka päättynyt"
        : prog.isUpcoming
          ? "Ei vielä matkalla"
          : `${prog.pct} % matkasta`;
    const progressEl = el("div", { class: "tp-route-progress" }, [
      el("div", { class: "tp-route-labels" }, [
        el("div", { class: "tp-route-end" }, [
          el("span", { class: "tp-route-station", text: stationName(route.origin) }),
          el("span", { class: "mono muted", text: depTime }),
        ]),
        el("span", { class: "tp-route-mid mono", text: midText }),
        el("div", { class: "tp-route-end is-dest" }, [
          el("span", { class: "tp-route-station", text: stationName(route.dest) }),
          el("span", { class: "mono muted", text: arrTime }),
        ]),
      ]),
      el("div", { class: "tp-route-track" }, [fill, dot]),
    ]);

    // 6 live-telemetria- ja perustietoruutua
    const metrics = el("div", { class: "tp-train-metrics" });

    // 1. Nopeus nyt
    const speedBar = speed !== null ? el("div", { class: "tp-speed-bar" }) : null;
    if (speedBar) {
      const denom = maxSpeed && maxSpeed > 0 ? maxSpeed : 200;
      const pct = Math.min(100, Math.max(0, Math.round((speed / denom) * 100)));
      const sFill = el("div", { class: "tp-speed-fill" });
      sFill.style.setProperty("--speed-pct", `${pct}%`);
      speedBar.appendChild(sFill);
    }
    metrics.appendChild(
      el("div", { class: "tp-metric-tile" }, [
        el("span", { class: "tp-metric-label", text: "Nopeus nyt" }),
        el("b", { class: "tp-metric-val", text: speed !== null ? `${speed} km/h` : "–" }),
        el("span", {
          class: "tp-metric-sub",
          text: speed !== null
            ? (maxSpeed ? `Kaluston maks. ${maxSpeed} km/h` : "Reaaliaikainen GPS-nopeus")
            : (dateStr === todayIso() ? "Ei GPS-sijaintia juuri nyt" : "Historiallinen vuoro"),
        }),
        speedBar,
      ])
    );

    // 2. Sijainti nyt
    let locVal = "–";
    let locSub = "Ei sijaintitietoa";
    if (hasGps) {
      const nearest = findNearestStation(lat, lon);
      locVal = nearest
        ? `${nearest.distKm < 1 ? `${Math.round(nearest.distKm * 1000)} m` : `~${nearest.distKm.toLocaleString("fi-FI", { maximumFractionDigits: 1 })} km`} · ${stationName(nearest.station.stationShortCode)}`
        : `${lat.toFixed(3)}, ${lon.toFixed(3)}`;
      const gpsTime = loc.timestamp ? `klo ${fmtTime(loc.timestamp)} · ` : "";
      locSub = `${gpsTime}${lat.toFixed(3)}° N, ${lon.toFixed(3)}° E`;
    } else if (prog.lastActualRow) {
      locVal = stationName(prog.lastActualRow.stationShortCode);
      locSub = `Viimeisin kirjaus klo ${fmtTime(prog.lastActualRow.actualTime)}`;
    }
    metrics.appendChild(
      el("div", { class: "tp-metric-tile" }, [
        el("span", { class: "tp-metric-label", text: "Sijainti nyt" }),
        el("b", { class: "tp-metric-val", text: locVal }),
        el("span", { class: "tp-metric-sub", text: locSub }),
      ])
    );

    // 3. Seuraava pysähdys
    let nextVal = "–";
    let nextSub = prog.isDone ? "Juna on saapunut pääteasemalle" : "Ei tulevia pysähdyksiä";
    if (prog.nextStopRow && !train.cancelled) {
      const estIso = prog.nextStopRow.liveEstimateTime || prog.nextStopRow.scheduledTime;
      const minsLeft = Math.round((new Date(estIso).getTime() - Date.now()) / 60000);
      nextVal = stationName(prog.nextStopRow.stationShortCode);
      const trackTxt = prog.nextStopRow.commercialTrack ? `Raide ${prog.nextStopRow.commercialTrack} · ` : "";
      const etaTxt = Number.isFinite(minsLeft) && minsLeft >= 0 && dateStr === todayIso() ? ` (${minsLeft} min)` : "";
      nextSub = `${trackTxt}klo ${fmtTime(estIso)}${etaTxt}`;
    }
    metrics.appendChild(
      el("div", { class: "tp-metric-tile" }, [
        el("span", { class: "tp-metric-label", text: "Seuraava pysähdys" }),
        el("b", { class: "tp-metric-val", text: nextVal }),
        el("span", { class: "tp-metric-sub", text: nextSub }),
      ])
    );

    // 4. Viive & täsmällisyys
    const delaySubParts = [];
    if (peak > delay) delaySubParts.push(`Huippu +${peak} min`);
    if (mainCause) delaySubParts.push(mainCause);
    metrics.appendChild(
      el("div", { class: "tp-metric-tile" }, [
        el("span", { class: "tp-metric-label", text: "Viive & täsmällisyys" }),
        el("b", { class: `tp-metric-val ${delayValCls}`, text: train.cancelled ? "Peruttu" : delay > 0 ? `+${delay} min` : "Aikataulussa" }),
        el("span", { class: "tp-metric-sub", text: delaySubParts.join(" · ") || "Ei kirjattuja viivesyitä" }),
      ])
    );

    // 5. Operaattori & kalusto
    const compSubParts = [];
    if (wagonCount) compSubParts.push(`${wagonCount} vaunua`);
    if (totalLen) compSubParts.push(`${totalLen} m`);
    if (amenities.size) compSubParts.push(Array.from(amenities).join(", "));
    metrics.appendChild(
      el("div", { class: "tp-metric-tile" }, [
        el("span", { class: "tp-metric-label", text: "Operaattori & kalusto" }),
        el("b", { class: "tp-metric-val", text: `${(train.operatorShortCode || "–").toUpperCase()} · ${train.trainType || "–"}` }),
        el("span", { class: "tp-metric-sub", text: compSubParts.join(" · ") || "Kokoonpanotietoa ei saatavilla" }),
      ])
    );

    // 6. Matkan kesto & tila
    metrics.appendChild(
      el("div", { class: "tp-metric-tile" }, [
        el("span", { class: "tp-metric-label", text: "Matkan kesto & vuoro" }),
        el("b", { class: "tp-metric-val", text: formatDuration(prog.durationMin) }),
        el("span", {
          class: "tp-metric-sub",
          text: `${depTime} → ${arrTime} · ${train.timetableType === "REGULAR" ? "Säännöllinen" : "Tilausjuna"}`,
        }),
      ])
    );

    // Jos kartta on jo olemassa saman junan päivityksessä, säilytä sen DOM-elementti
    let existingMapEl = null;
    if (preserveMiniMap && hasGps && state.trainMiniMap && state.trainMiniMapFor === `${train.trainNumber}|${train.departureDate}`) {
      existingMapEl = state.trainMiniMap.getContainer();
    }

    const bodyWrap = el("div", { class: "tp-train-body" }, [metrics]);
    let mapEl = null;
    if (hasGps) {
      mapEl = existingMapEl || el("div", { class: "tp-mini-map", role: "application", "aria-label": `Junan ${trainTitle(train)} sijaintikartta` });
      bodyWrap.appendChild(
        el("div", { class: "tp-mini-map-wrap" }, [
          mapEl,
          el("div", { class: "tp-mini-map-foot" }, [
            el("span", { text: loc.timestamp ? `Sijainti päivitetty klo ${fmtTime(loc.timestamp)}` : "Live-sijainti" }),
            el("button", { class: "tp-train-link", type: "button", text: "Avaa live-kartalla →", on: { click: () => openTrainOnMap(train.trainNumber) } }),
          ]),
        ])
      );
    }

    // Junan aktiiviset matkustajatiedotteet
    const msgs = getTrainMessages(train.trainNumber, train.departureDate);
    let noticesEl = null;
    if (msgs.length) {
      const hasDisruption = msgs.some((m) => m.kind === "disruption");
      noticesEl = el("div", { class: hasDisruption ? "tp-train-notices" : "tp-train-notices is-info", role: "note" }, [
        el("div", { class: "tp-train-notices-head" }, [
          el("span", { text: `Matkustajatiedotteet (${msgs.length})` }),
        ]),
        ...msgs.map((m) =>
          el("div", { class: "tp-train-notice-item" }, [
            m.stations.length
              ? el("div", { class: "tp-train-notice-meta", text: m.stations.slice(0, 5).map(stationName).join(", ") })
              : null,
            el("div", { text: m.text }),
          ])
        ),
      ]);
    }

    clear(head);
    head.appendChild(headRow);
    head.appendChild(progressEl);
    head.appendChild(bodyWrap);
    if (noticesEl) head.appendChild(noticesEl);

    if (hasGps && mapEl) {
      renderTrainMiniMap(mapEl, loc, train);
    } else if (!hasGps) {
      destroyTrainMiniMap();
    }
  }

  async function refreshSelectedTrainLive() {
    if (state.activeTab !== "junat") return;
    const t = state.selectedTrain;
    if (!t || !t.runningCurrently || state.selectedTrainDate !== todayIso()) return;
    try {
      const [details, locs] = await Promise.all([
        apiGet(`/trains/${encodeURIComponent(state.selectedTrainDate)}/${encodeURIComponent(t.trainNumber)}`),
        apiGet(`/train-locations/latest/${encodeURIComponent(t.trainNumber)}`).catch(() => []),
        ensureMessages(false).catch(() => []),
      ]);
      const fresh = Array.isArray(details) ? details[0] : null;
      if (!fresh || state.selectedTrainNum !== fresh.trainNumber) return;
      const loc = Array.isArray(locs) && locs[0] ? locs[0] : state.selectedTrainLoc;
      state.selectedTrain = fresh;
      state.selectedTrainLoc = loc || null;
      if (loc) state.locationsByTrain.set(fresh.trainNumber, loc);
      renderTrainHeroCard(fresh, state.selectedTrainComp, state.selectedTrainLoc, state.selectedTrainDate, true);
      renderTrainDelayChart(fresh);
      renderTrainTimetableRows(fresh);
    } catch (e) {}
  }

  function fmtDateFi(dateStr) {
    if (!dateStr || typeof dateStr !== "string") return "–";
    const parts = dateStr.slice(0, 10).split("-");
    if (parts.length !== 3) return dateStr;
    return `${Number(parts[2])}.${Number(parts[1])}.${parts[0]}`;
  }

  function fmtDateWithWeekdayFi(dateStr) {
    if (!dateStr || typeof dateStr !== "string") return "–";
    const d = new Date(`${dateStr.slice(0, 10)}T12:00:00`);
    if (Number.isNaN(d.getTime())) return fmtDateFi(dateStr);
    const wd = WEEKDAY_LABELS[(d.getDay() + 6) % 7];
    return `${wd} ${fmtDateFi(dateStr)}`;
  }

  function fmtHistMin(val) {
    if (val == null || !Number.isFinite(val)) return "–";
    return val > 180 ? ">180 min" : `${Math.round(val)} min`;
  }

  function fmtDelayNum(val) {
    return typeof val === "number" && Number.isFinite(val)
      ? `${val.toLocaleString("fi-FI", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} min`
      : "–";
  }

  function trainVerdictMeta(punctPct) {
    if (punctPct >= 90) return { label: "Erittäin täsmällinen", cls: "is-ok" };
    if (punctPct >= 80) return { label: "Pääosin aikataulussa", cls: "is-ok" };
    if (punctPct >= 65) return { label: "Melko usein myöhässä", cls: "is-warn" };
    return { label: "Usein myöhässä", cls: "is-severe" };
  }

  function punctToneClass(pct) {
    if (pct >= 85) return "is-ok";
    if (pct >= 75) return "is-warn";
    if (pct >= 60) return "is-late";
    return "is-severe";
  }

  async function ensureTrainHistory(trainNumber) {
    const num = Number(trainNumber);
    if (!Number.isFinite(num) || num <= 0) return null;
    const shard = Math.abs(Math.trunc(num)) % TRAIN_HISTORY_SHARDS;
    let payload = null;
    if (state.trainHistoryShards.has(shard)) {
      payload = state.trainHistoryShards.get(shard);
    } else {
      try {
        const res = await fetch(`data/trains/${shard}.json`, { cache: "no-cache" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        payload = await res.json();
        state.trainHistoryShards.set(shard, payload);
      } catch (e) {
        state.trainHistoryShards.set(shard, null);
        return null;
      }
    }
    if (!payload || !payload.trains) return null;
    const record = payload.trains[String(num)];
    if (!record) return null;
    return {
      record,
      causeCodes: Array.isArray(payload.causeCodes) ? payload.causeCodes : [],
      benchmarks: payload.benchmarks || {},
      latestDate: payload.latestDate || null,
    };
  }

  function renderTrainYearlySvg(container, yearlyRows) {
    clear(container);
    if (!Array.isArray(yearlyRows) || !yearlyRows.length) {
      container.appendChild(el("div", { class: "muted", text: "Ei vuosikohtaista dataa." }));
      return;
    }
    const w = 460;
    const h = 210;
    const padL = 40;
    const padR = 14;
    const padT = 18;
    const padB = 30;
    const iw = w - padL - padR;
    const ih = h - padT - padB;
    const n = yearlyRows.length;
    const slotW = iw / n;
    const barW = Math.min(44, Math.max(14, slotW * 0.62));
    const yOf = (pct) => padT + ((100 - Math.max(0, Math.min(100, pct))) / 100) * ih;

    const svg = svgEl("svg", {
      class: "tp-svg",
      viewBox: `0 0 ${w} ${h}`,
      role: "img",
      "aria-label": "Junan vuosikohtainen täsmällisyys prosentteina",
    });

    [0, 25, 50, 75, 100].forEach((tick) => {
      const y = yOf(tick);
      svg.appendChild(svgEl("line", { class: "tp-svg-grid", x1: padL, y1: y, x2: w - padR, y2: y }));
      svg.appendChild(
        svgEl("text", { class: "tp-svg-axis", x: padL - 6, y: y + 4, "text-anchor": "end" }, [
          document.createTextNode(`${tick}%`),
        ])
      );
    });

    yearlyRows.forEach((row, i) => {
      const yr = row[0];
      const op = row[1] || 0;
      const ot5 = row[2] || 0;
      const dsum = row[3] || 0;
      const canc = row[4] || 0;
      const pct = op > 0 ? (ot5 / op) * 100 : 0;
      const avgD = op > 0 ? dsum / op : 0;
      const cx = padL + i * slotW + slotW / 2;
      const x = cx - barW / 2;
      const y = op > 0 ? yOf(pct) : h - padB;
      const bh = Math.max(0, h - padB - y);
      const barCls = op <= 0 ? "tp-svg-bar" : pct >= 85 ? "tp-svg-bar is-ok" : pct >= 70 ? "tp-svg-bar is-warn" : "tp-svg-bar is-late";
      const rect = svgEl("rect", { class: barCls, x, y, width: barW, height: bh, rx: 3 });
      svg.appendChild(rect);
      if (op > 0 && n <= 8) {
        svg.appendChild(
          svgEl("text", { class: "tp-svg-axis", x: cx, y: Math.max(padT + 9, y - 5), "text-anchor": "middle" }, [
            document.createTextNode(`${Math.round(pct)}%`),
          ])
        );
      }
      svg.appendChild(
        svgEl("text", { class: "tp-svg-axis", x: cx, y: h - 10, "text-anchor": "middle" }, [
          document.createTextNode(String(yr)),
        ])
      );
      const hit = svgEl("rect", { class: "tp-svg-hit", x: padL + i * slotW, y: padT, width: slotW, height: ih });
      hit.addEventListener("mousemove", (ev) =>
        showTooltip(ev, [
          `Vuosi ${yr}`,
          `Täsmällisyys (≤ 5 min): ${op > 0 ? fmtPct(pct) : "–"}`,
          `Ajettu: ${fmtNum(op)} · Peruttu: ${fmtNum(canc)}`,
          `Keskiviive: ${op > 0 ? fmtDelayNum(avgD) : "–"}`,
        ])
      );
      hit.addEventListener("mouseleave", hideTooltip);
      svg.appendChild(hit);
    });
    container.appendChild(svg);
  }

  async function renderTrainHistoryCard(trainNumber, currentDate, seq) {
    const card = $("trainHistoryCard");
    const sub = $("trainHistorySub");
    const badge = $("trainHistoryVerdictBadge");
    const summaryEl = $("trainHistorySummary");
    const kpisEl = $("trainHistoryKpis");
    const gridEl = $("trainHistoryGrid");
    const yearlyEl = $("trainHistoryYearly");
    const bucketsEl = $("trainHistoryBuckets");
    const causesWrap = $("trainHistoryCausesWrap");
    const causesEl = $("trainHistoryCauses");
    const wdWrap = $("trainHistoryWeekdaysWrap");
    const wdEl = $("trainHistoryWeekdays");
    const recentWrap = $("trainHistoryRecentWrap");
    const recentBody = $("trainHistoryRecentBody");
    if (!card) return;

    card.hidden = false;
    sub.textContent = "Ladataan junan kulkuhistoriaa…";
    badge.hidden = true;
    summaryEl.textContent = "Haetaan historiallisia kulkuja arkistosta…";
    clear(kpisEl);
    clear(yearlyEl);
    clear(bucketsEl);
    clear(causesEl);
    clear(wdEl);
    clear(recentBody);
    gridEl.hidden = true;
    causesWrap.hidden = true;
    wdWrap.hidden = true;
    recentWrap.hidden = true;

    const [hist] = await Promise.all([
      ensureTrainHistory(trainNumber),
      state.statsData ? Promise.resolve(state.statsData) : ensureStatsData().catch(() => null),
    ]);
    if (seq !== state.trainLoadSeq) return;

    if (!hist || !hist.record) {
      sub.textContent = "Ei historiatietoa";
      summaryEl.textContent = `Junalle ${trainNumber} ei löytynyt historiallisia kulkuja arkistosta.`;
      return;
    }

    const { record, causeCodes, benchmarks } = hist;
    const [totalAll, operated, cancelled, onTime5, onTime3, delaySum, maxDelaySum, worstDelay, p50, p90] = record.s || [];
    const [depDelayed, recovered, depDelaySum, depSamples] = record.r || [0, 0, 0, 0];
    const buckets = Array.isArray(record.b) ? record.b : [0, 0, 0, 0, 0];
    const yearly = Array.isArray(record.y) ? record.y : [];
    const weekdays = Array.isArray(record.w) ? record.w : [];
    const causes = Array.isArray(record.k) ? record.k : [];
    const recent = Array.isArray(record.h) ? record.h : [];

    const catKeys = ["Long-distance", "Commuter", "Cargo"];
    const catKey = catKeys[record.c] || "";
    const catName = CAT_LABELS[catKey] || "sama luokka";
    const routeText = record.o && record.d ? `${stationName(record.o)} → ${stationName(record.d)} · ` : "";
    const rangeText = record.f && record.u ? `${fmtDateFi(record.f)}–${fmtDateFi(record.u)}` : "";
    sub.textContent = `${routeText}${catName}${rangeText ? ` · ${rangeText}` : ""}`;

    const punct5 = operated > 0 ? (onTime5 / operated) * 100 : null;
    const punct3 = operated > 0 ? (onTime3 / operated) * 100 : null;
    const avgDelay = operated > 0 ? delaySum / operated : null;
    const avgPeak = operated > 0 ? maxDelaySum / operated : null;
    const cancelRate = totalAll > 0 ? (cancelled / totalAll) * 100 : 0;

    const bench = benchmarks ? benchmarks[String(record.c)] : null;
    const benchOp = bench && bench[1] ? bench[1] : 0;
    const benchPunct5 = benchOp > 0 ? (bench[3] / benchOp) * 100 : null;
    const benchDiff = punct5 !== null && benchPunct5 !== null ? punct5 - benchPunct5 : null;
    const diffStr =
      benchDiff !== null
        ? `${benchDiff >= 0 ? "+" : "−"}${Math.abs(benchDiff).toLocaleString("fi-FI", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} %-yks.`
        : "";

    if (punct5 !== null) {
      const verdict = trainVerdictMeta(punct5);
      badge.textContent = verdict.label;
      badge.className = `tp-badge ${verdict.cls}`;
      badge.hidden = false;
      const cmpSentence =
        benchDiff !== null
          ? ` (${diffStr} ${catName.toLowerCase()}n keskiarvosta ${fmtPct(benchPunct5)})`
          : "";
      summaryEl.textContent =
        `Juna ${trainNumber} on ollut saapumisaikataulussa (≤ 5 min) ${fmtPct(punct5)} ajetuista vuoroista${cmpSentence}. ` +
        `Keskimääräinen saapumisviive on ${fmtDelayNum(avgDelay)} (mediaani ${fmtHistMin(p50)}, P90 ${fmtHistMin(p90)}).`;
    } else {
      badge.textContent = "Vain peruttuja";
      badge.className = "tp-badge is-severe";
      badge.hidden = false;
      summaryEl.textContent = `Junalla ${trainNumber} ei ole ajettuja vuoroja historiassa (${fmtNum(cancelled)} peruttu).`;
    }

    // 6 KPI-korttia
    const punctDelta = benchDiff !== null ? `${diffStr} vs. luokka` : null;
    const punctDeltaCls = benchDiff !== null ? (benchDiff >= 0 ? "good" : "bad") : "";
    const punctSub = catKey === "Commuter" && punct3 !== null ? `≤ 3 min: ${fmtPct(punct3)}` : `Ajoissa ${fmtNum(onTime5)} kpl`;
    kpisEl.appendChild(renderKpi("Täsmällisyys (≤ 5 min)", punct5 !== null ? fmtPct(punct5) : "–", punctSub, punctDelta, punctDeltaCls));
    kpisEl.appendChild(renderKpi("Keskiviive (saap.)", avgDelay !== null ? fmtDelayNum(avgDelay) : "–", `Med. ${fmtHistMin(p50)} · P90 ${fmtHistMin(p90)}`));
    kpisEl.appendChild(renderKpi("Ajetut vuorot", fmtNum(operated), `Yhteensä ${fmtNum(totalAll)} merkintää`));
    kpisEl.appendChild(renderKpi("Perutut vuorot", fmtPct(cancelRate), `${fmtNum(cancelled)} kpl peruttu`));
    kpisEl.appendChild(renderKpi("Huippuviive keskim.", avgPeak !== null ? fmtDelayNum(avgPeak) : "–", `Ennätys +${fmtNum(worstDelay)} min`));

    if (depDelayed >= 5) {
      const recPct = (recovered / depDelayed) * 100;
      const avgDep = depSamples > 0 ? depDelaySum / depSamples : 0;
      kpisEl.appendChild(renderKpi("Kirimiskyky", fmtPct(recPct), `${fmtNum(recovered)} / ${fmtNum(depDelayed)} kiri (lähtö ${fmtDelayNum(avgDep)})`));
    } else if (causes.length) {
      const topCode = causeCodes[causes[0][0]] || "";
      const topName = state.causeMap.get(topCode) || topCode || "–";
      kpisEl.appendChild(renderKpi("Yleisin syy", topName, `${fmtNum(causes[0][1])} merkintää`));
    } else {
      kpisEl.appendChild(renderKpi("Kirimiskyky", "–", "Ei riittävästi lähtöviiveitä"));
    }

    // Vuosikuvaaja + vakavuusjakauma + Top 3 syyt
    if (operated > 0 || yearly.length) {
      gridEl.hidden = false;
      renderTrainYearlySvg(yearlyEl, yearly);

      const bTotal = buckets.reduce((s, v) => s + (v || 0), 0) || 1;
      BUCKET_META.forEach((meta, i) => {
        const cnt = buckets[i] || 0;
        const pct = (cnt / bTotal) * 100;
        const fill = el("div", { class: `tp-bar-fill ${meta.cls}` });
        fill.style.setProperty("width", `${pct.toFixed(1)}%`);
        bucketsEl.appendChild(
          el("div", { class: "tp-bar-row" }, [
            el("span", { class: "tp-bar-label", text: meta.label }),
            el("div", { class: "tp-bar-track" }, fill),
            el("span", { class: "tp-bar-val", text: `${fmtPct(pct)} (${fmtNum(cnt)})` }),
          ])
        );
      });

      if (causes.length) {
        causesWrap.hidden = false;
        const maxCauseCnt = causes[0][1] || 1;
        causes.forEach(([cIdx, cnt]) => {
          const code = causeCodes[cIdx] || "";
          const name = state.causeMap.get(code) || code || "Tuntematon";
          const pct = (cnt / maxCauseCnt) * 100;
          const fill = el("div", { class: "tp-bar-fill is-warn" });
          fill.style.setProperty("width", `${pct.toFixed(1)}%`);
          causesEl.appendChild(
            el("div", { class: "tp-bar-row" }, [
              el("span", { class: "tp-bar-label", text: name, title: name }),
              el("div", { class: "tp-bar-track" }, fill),
              el("span", { class: "tp-bar-val", text: `${fmtNum(cnt)} kpl` }),
            ])
          );
        });
      }
    }

    // Viikonpäiväprofiili Ma-Su
    if (weekdays.some((w) => w && w[0] > 0)) {
      wdWrap.hidden = false;
      WEEKDAY_LABELS.forEach((dayLabel, idx) => {
        const slot = weekdays[idx] || [0, 0, 0];
        const wOp = slot[0] || 0;
        const wOt = slot[1] || 0;
        const wDs = slot[2] || 0;
        const wPct = wOp > 0 ? (wOt / wOp) * 100 : null;
        const wAvg = wOp > 0 ? wDs / wOp : null;
        const tone = wPct === null ? "" : ` ${punctToneClass(wPct)}`;
        wdEl.appendChild(
          el("div", { class: `tp-wd-tile${tone}` }, [
            el("span", { class: "tp-wd-day", text: dayLabel }),
            el("b", { class: "tp-wd-pct", text: wPct !== null ? fmtPct(wPct) : "–" }),
            el("span", { class: "tp-wd-meta", text: wAvg !== null ? `${fmtDelayNum(wAvg)} · ${fmtNum(wOp)}` : "Ei vuoroja" }),
          ])
        );
      });
    }

    // Viimeisimmät 20 kulkua
    if (recent.length) {
      recentWrap.hidden = false;
      recent.forEach((run) => {
        const rDate = run[0];
        const rCanc = Boolean(run[1]);
        const rPeak = run[2] || 0;
        const rFinal = run[3] != null ? Math.max(0, run[3]) : rPeak;
        const rCauseIdx = run[4];
        const rCauseCode = rCauseIdx >= 0 ? causeCodes[rCauseIdx] || "" : "";
        const rCauseName = rCauseCode ? (state.causeMap.get(rCauseCode) || rCauseCode) : "";
        const isCurrent = rDate === currentDate;
        recentBody.appendChild(
          el("tr", { class: isCurrent ? "is-current" : "", "aria-current": isCurrent ? "date" : null }, [
            el("td", { class: "mono", text: fmtDateWithWeekdayFi(rDate) }),
            el("td", null, delayBadge(rFinal, rCanc)),
            el("td", { class: "mono", text: rCanc ? "–" : rPeak > 0 ? `+${rPeak} min` : "0 min" }),
            el("td", { class: "tp-cause-cell", text: rCauseName || "–", title: rCauseName || "" }),
            el(
              "td",
              null,
              isCurrent
                ? el("span", { class: "tp-badge is-ok", text: "Nykyinen" })
                : el("button", {
                    class: "tp-train-link",
                    type: "button",
                    text: "Näytä",
                    on: { click: () => navigateToTrain(trainNumber, rDate, { replaceHistory: true }) },
                  })
            ),
          ])
        );
      });
    }
  }

  async function loadTrainDetails(num, dateStr) {
    const trainNum = Number(num);
    if (!Number.isFinite(trainNum) || trainNum <= 0 || !dateStr) return;
    const seq = ++state.trainLoadSeq;
    destroyTrainMiniMap();
    state.selectedTrain = null;
    state.selectedTrainNum = trainNum;
    state.selectedTrainDate = dateStr;
    state.selectedTrainComp = null;
    state.selectedTrainLoc = null;
    document.title = `Juna ${trainNum} (${fmtDateFi(dateStr)}) · ${DEFAULT_PAGE_TITLE}`;

    const head = $("trainHeaderCard");
    clear(head);
    head.appendChild(el("h2", { id: "trainFocusHeading", tabindex: "-1", text: `Juna ${trainNum} · ${fmtDateFi(dateStr)}` }));
    head.appendChild(el("div", { class: "muted", text: `Haetaan junan ${trainNum} tietoja…` }));
    $("trainCompCard").hidden = true;
    $("trainDelayChartCard").hidden = true;
    $("trainTimetableCard").hidden = true;
    renderTrainFavs();
    setTrainFocusMode(true, { moveFocus: true });

    // Käynnistä historiayhteenveto rinnakkain live-hakujen kanssa
    renderTrainHistoryCard(trainNum, dateStr, seq);

    try {
      await Promise.all([loadStations().catch(() => []), loadCauseMetadata().catch(() => {})]);
      if (seq !== state.trainLoadSeq) return;
      const [details, comp, locRes] = await Promise.all([
        apiGet(`/trains/${encodeURIComponent(dateStr)}/${encodeURIComponent(trainNum)}`),
        apiGet(`/compositions/${encodeURIComponent(dateStr)}/${encodeURIComponent(trainNum)}`).catch(() => null),
        dateStr === todayIso()
          ? apiGet(`/train-locations/latest/${encodeURIComponent(trainNum)}`).catch(() => [])
          : Promise.resolve([]),
        ensureMessages(false).catch(() => []),
      ]);
      if (seq !== state.trainLoadSeq) return;
      const train = Array.isArray(details) ? details[0] : null;
      if (!train) {
        clear(head);
        head.appendChild(el("h2", { id: "trainFocusHeading", tabindex: "-1", text: `Juna ${trainNum} · ${fmtDateFi(dateStr)}` }));
        head.appendChild(
          el("div", {
            class: "muted",
            text: `Junaa ${trainNum} ei löytynyt päivälle ${fmtDateFi(dateStr)}. Katso alta junan kulkuhistoria ja valitse jokin viimeaikainen vuoropäivä.`,
          })
        );
        $("trainCompCard").hidden = true;
        $("trainDelayChartCard").hidden = true;
        $("trainTimetableCard").hidden = true;
        clear($("trainRowsBody"));
        return;
      }
      const loc =
        dateStr === todayIso()
          ? ((Array.isArray(locRes) && locRes[0]) || state.locationsByTrain.get(trainNum) || null)
          : null;
      state.selectedTrain = train;
      state.selectedTrainComp = comp;
      state.selectedTrainLoc = loc;
      if (loc) state.locationsByTrain.set(trainNum, loc);
      document.title = `${trainTitle(train)} (${fmtDateFi(dateStr)}) · ${DEFAULT_PAGE_TITLE}`;
      renderTrainFavs();

      renderTrainHeroCard(train, comp, loc, dateStr, false);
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

      $("trainTimetableCard").hidden = false;
      renderTrainTimetableRows(train);
    } catch (e) {
      if (seq !== state.trainLoadSeq) return;
      clear(head);
      head.appendChild(el("h2", { id: "trainFocusHeading", tabindex: "-1", text: `Juna ${trainNum} · ${fmtDateFi(dateStr)}` }));
      head.appendChild(el("div", { class: "muted", text: "Junan reaaliaikaisten tietojen haku epäonnistui." }));
      $("trainCompCard").hidden = true;
      $("trainDelayChartCard").hidden = true;
      $("trainTimetableCard").hidden = true;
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
          el("td", null, el("button", { class: "tp-train-link", type: "button", text: trainTitle(t), on: { click: () => openTrainDetails(t.trainNumber, t.departureDate, { fromBaseSearch: true }) } })),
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
    const tab = qIdx < 0 ? raw : raw.slice(0, qIdx);
    const params = qIdx < 0 ? new URLSearchParams() : new URLSearchParams(raw.slice(qIdx + 1));
    if (tab === "junat") {
      if (params.get("n")) {
        const n = Number(params.get("n"));
        const d = params.get("d") || todayIso();
        if (n > 0) {
          $("trainNumInput").value = String(n);
          $("trainDateInput").value = d;
          loadTrainDetails(n, d);
        }
      } else if (state.selectedTrainNum !== null || !$("trainResult").hidden) {
        closeTrainDetails({ updateHash: false, focusSearch: false });
      }
      return;
    }
    if (qIdx < 0) return;
    if (tab === "asemat" && params.get("s")) {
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
      if (state.trainMiniMap) setTimeout(() => state.trainMiniMap && state.trainMiniMap.invalidateSize(), 60);
      state.timers.train = setInterval(refreshSelectedTrainLive, 15000);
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

    document.querySelectorAll("#liveScopeChips .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.liveScope = btn.dataset.liveScope || "";
        document.querySelectorAll("#liveScopeChips .chip").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        renderLiveDashboard();
      });
    });

    document.querySelectorAll("#liveThemeChips .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.liveTheme = btn.dataset.liveTheme || "delays";
        document.querySelectorAll("#liveThemeChips .chip").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        renderLiveDashboard();
      });
    });

    document.querySelectorAll("#liveStatusFilter .chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.liveTableStatus = btn.dataset.liveStatus || "ALL";
        document.querySelectorAll("#liveStatusFilter .chip").forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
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
      syncMiniMapTheme();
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

    // Junatiedot & fokusnäkymä
    $("trainDateInput").value = todayIso();
    $("trainLoadBtn").addEventListener("click", () => {
      const n = Number($("trainNumInput").value);
      const d = $("trainDateInput").value || todayIso();
      if (n > 0) openTrainDetails(n, d, { fromBaseSearch: true });
    });
    $("trainFavBtn").addEventListener("click", toggleSelectedTrainFav);
    $("trainFocusFavBtn").addEventListener("click", toggleSelectedTrainFav);
    $("trainBackBaseBtn").addEventListener("click", () => {
      closeTrainDetails({ updateHash: true, focusSearch: true });
    });
    $("trainBackOriginBtn").addEventListener("click", () => {
      const ret = state.trainReturnTab;
      closeTrainDetails({ updateHash: false, focusSearch: false });
      if (ret) tabsApi.goTab(ret);
    });
    $("trainFocusPrevDay").addEventListener("click", () => {
      if (state.selectedTrainNum !== null) {
        navigateToTrain(state.selectedTrainNum, shiftDateIso(state.selectedTrainDate, -1), { replaceHistory: true });
      }
    });
    $("trainFocusNextDay").addEventListener("click", () => {
      if (state.selectedTrainNum !== null) {
        navigateToTrain(state.selectedTrainNum, shiftDateIso(state.selectedTrainDate, 1), { replaceHistory: true });
      }
    });
    $("trainFocusTodayBtn").addEventListener("click", () => {
      if (state.selectedTrainNum !== null) {
        navigateToTrain(state.selectedTrainNum, todayIso(), { replaceHistory: true });
      }
    });
    $("trainFocusDate").addEventListener("change", (e) => {
      const val = e.target.value;
      if (val && state.selectedTrainNum !== null) {
        navigateToTrain(state.selectedTrainNum, val, { replaceHistory: true });
      }
    });
    $("tabbtn-junat").addEventListener("click", () => {
      if (state.activeTab === "junat" && state.selectedTrainNum !== null && location.hash.slice(1) === "junat") {
        closeTrainDetails({ updateHash: false, focusSearch: true });
      }
    });
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (state.activeTab !== "junat" || state.selectedTrainNum === null) return;
      const active = document.activeElement;
      if (active && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName)) return;
      if (document.querySelector(".leaflet-popup")) return;
      closeTrainDetails({ updateHash: true, focusSearch: true });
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
