import { fmtDelta, fmtTime, getJson, postJson, showToast, store } from "./api.js";

const tabCountEl = document.querySelector("#tab-count");
const trendCardTagEl = document.querySelector("#trend-card-tag");
const trendSummaryEl = document.querySelector("#trend-summary");
const trendChartEl = document.querySelector("#trend-chart");
const historyCountEl = document.querySelector("#history-count");
const historyListTitleEl = document.querySelector("#history-list-title");
const historyListSubEl = document.querySelector("#history-list-sub");
const historyListEl = document.querySelector("#history-list");
const groupStatsEl = document.querySelector("#group-stats");
const groupStatsTagEl = document.querySelector("#group-stats-tag");
const labLocalWrapEl = document.querySelector("#lab-local-wrap");
const labLocalListEl = document.querySelector("#lab-local-list");
const labClearLocalBtn = document.querySelector("#lab-clear-local");
const labSourceSelectEl = document.querySelector("#lab-source-select");
const labHintEl = document.querySelector("#lab-hint");
const expGroupEl = document.querySelector("#exp-group");
const ntcDeltaEl = document.querySelector("#ntc-delta");
const expGroupLabEl = document.querySelector("#exp-group-lab");
const ntcDeltaLabEl = document.querySelector("#ntc-delta-lab");
const saveLabBtn = document.querySelector("#save-lab");

const patientTrendTitleEl = document.querySelector("#patient-trend-title");
const patientTrendSummaryEl = document.querySelector("#patient-trend-summary");
const patientTrendChartEl = document.querySelector("#patient-trend-chart");

const archivePickListEl = document.querySelector("#archive-pick-list");
const archivePickAllBtn = document.querySelector("#archive-pick-all");
const archivePickNoneBtn = document.querySelector("#archive-pick-none");
const archivePickCountEl = document.querySelector("#archive-pick-count");
const archiveSourceSelectEl = document.querySelector("#archive-source-select");
const archiveTrendTagEl = document.querySelector("#archive-trend-tag");
const archiveTrendSummaryEl = document.querySelector("#archive-trend-summary");
const archiveTrendChartEl = document.querySelector("#archive-trend-chart");

const LOCAL_LAB_KEY = "chuangkou_trend_lab_entries_v1";

let sendActionRef = null;
let setActivePageRef = null;
let loadArchiveByIdRef = null;
let archiveTrendItems = [];
let activeTrendSourceKey = "__archives__";
let activeTrendSourceItems = [];
let activeTrendSourceLabel = "检测存档";
let trendPatientsCache = [];
let archiveTrendInitialized = false;
let archiveSourceInitKey = "";
let lastMeasuredTotal = 0;
let lastCanLiveSave = false;
let lastImportedKey = "";
let localLabEntries = loadLocalLabEntries();

export function pickMeasureDelta(metrics) {
  const real = numOrNull(metrics?.delta_t_c);
  if (real !== null) return { value: real, approx: false };
  const est = numOrNull(metrics?.estimated_delta_t_c);
  if (est !== null) return { value: est, approx: true };
  return { value: null, approx: false };
}

function loadLocalLabEntries() {
  try {
    const raw = localStorage.getItem(LOCAL_LAB_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x && Number.isFinite(Number(x.delta))) : [];
  } catch (_err) {
    return [];
  }
}

function persistLocalLabEntries() {
  try {
    localStorage.setItem(LOCAL_LAB_KEY, JSON.stringify(localLabEntries));
  } catch (_err) {
    // 忽略存储受限
  }
}

function numOrNull(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function computeTrendSummary(rowsAsc, isSemi = false) {
  if (!rowsAsc || rowsAsc.length < 2) {
    return {
      direction: "none",
      change_c: 0,
      alert: false,
      summary: "尚无足够历史记录（至少保存 2 次以追踪趋势）",
    };
  }
  const recent = rowsAsc.slice(-5);
  const dLast = Number(recent[recent.length - 1].delta);
  const dPrev = Number(recent[recent.length - 2].delta);
  const diff = Math.round((dLast - dPrev) * 100) / 100;
  const vals = recent.map((r) => Number(r.delta));
  const span = Math.round((Math.max(...vals) - Math.min(...vals)) * 100) / 100;
  const monotonicUp =
    recent.length >= 3 && Number(recent[recent.length - 3].delta) < dPrev && dPrev < dLast;
  const suffix = isSemi ? "，半定量参考" : "";
  if (diff >= 0.35 || (monotonicUp && dLast - Number(recent[recent.length - 3].delta) >= 0.4)) {
    return {
      direction: "up",
      change_c: diff,
      alert: true,
      summary: `↑ 温差呈上升趋势（较上次 ${diff >= 0 ? "+" : ""}${diff.toFixed(2)} °C，近期极差 ${span.toFixed(2)} °C${suffix}）`,
    };
  }
  if (diff <= -0.35) {
    return {
      direction: "down",
      change_c: diff,
      alert: false,
      summary: `↓ 温差呈回落趋势（较上次 ${diff >= 0 ? "+" : ""}${diff.toFixed(2)} °C${suffix}）`,
    };
  }
  return {
    direction: "stable",
    change_c: diff,
    alert: false,
    summary: `→ 温差平稳（较上次 ${diff >= 0 ? "+" : ""}${diff.toFixed(2)} °C，近期散布 ${span.toFixed(2)} °C${suffix}）`,
  };
}

function computeGroupStats(rows) {
  const byGroup = new Map();
  if (rows.length > 0) byGroup.set("全部", rows);
  for (const item of rows) {
    const g = String(item.group || "日常初筛").trim() || "日常初筛";
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(item);
  }
  const out = {};
  for (const [gName, items] of byGroup.entries()) {
    if (!items.length) continue;
    const deltas = items.map((x) => Number(x.delta));
    const n = deltas.length;
    const mean = deltas.reduce((a, b) => a + b, 0) / n;
    const variance = n >= 2 ? deltas.reduce((a, b) => a + (b - mean) ** 2, 0) / n : 0;
    const sd = n >= 2 ? Math.sqrt(variance) : 0;
    const spread = n >= 2 ? Math.max(...deltas) - Math.min(...deltas) : 0;
    const ntcErrs = items
      .filter((x) => x.ntc_delta !== null && x.ntc_delta !== undefined && Number.isFinite(Number(x.ntc_delta)))
      .map((x) => Math.abs(Number(x.delta) - Number(x.ntc_delta)));
    out[gName] = {
      count: n,
      mean: Math.round(mean * 100) / 100,
      sd: Math.round(sd * 1000) / 1000,
      spread: Math.round(spread * 100) / 100,
      repeatability_ok: n >= 2 ? spread <= 0.3 : null,
      ntc_count: ntcErrs.length,
      ntc_mae: ntcErrs.length ? Math.round((ntcErrs.reduce((a, b) => a + b, 0) / ntcErrs.length) * 100) / 100 : null,
    };
  }
  return out;
}

function getActiveLabSource() {
  if (lastMeasuredTotal > 0 && store.lastRecordsData) {
    return {
      mode: "real",
      rows: store.lastRecordsData.records || [],
      groups: store.lastRecordsData.groups || {},
      trend: store.lastRecordsData.trend || null,
    };
  }
  if (localLabEntries.length > 0) {
    const sortedAsc = [...localLabEntries].sort((a, b) => String(a.time || "").localeCompare(String(b.time || "")));
    return {
      mode: "local",
      rows: [...sortedAsc].reverse(),
      groups: computeGroupStats(sortedAsc),
      trend: computeTrendSummary(sortedAsc, true),
    };
  }
  return {
    mode: "empty",
    rows: [],
    groups: {},
    trend: null,
  };
}

function syncTrendBadge() {
  if (!tabCountEl) return;
  if (lastMeasuredTotal > 0) {
    tabCountEl.textContent = String(lastMeasuredTotal);
  } else if (archiveTrendItems.length > 0) {
    tabCountEl.textContent = String(archiveTrendItems.length);
  } else {
    tabCountEl.textContent = String(localLabEntries.length || 0);
  }
}

function createSvg(ns, tag, attrs = {}) {
  const el = document.createElementNS(ns, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

export function renderTrendChart(recordsDesc) {
  const ns = "http://www.w3.org/2000/svg";
  trendChartEl.replaceChildren();
  const points = [...(recordsDesc || [])].slice(0, 18).reverse();
  const W = 660;
  const H = 200;
  const padL = 38;
  const padR = 20;
  const padT = 18;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  if (points.length === 0) {
    const txt = createSvg(ns, "text", {
      x: W / 2,
      y: H / 2 + 4,
      "text-anchor": "middle",
      fill: "#7d909b",
      "font-size": "13",
    });
    txt.textContent = "采集稳定帧并归档至少 1 条记录后自动生成 ΔT 纵向趋势折线";
    trendChartEl.appendChild(txt);
    return;
  }

  const maxVal = Math.max(3.2, ...points.map((p) => p.delta + 0.4));
  const minVal = Math.min(0.0, ...points.map((p) => p.delta - 0.2));
  const yOf = (v) => padT + ((maxVal - v) / Math.max(0.5, maxVal - minVal)) * plotH;
  const xOf = (i) => (points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW);

  for (const [thr, color, label] of [
    [1.0, "#f59e0b", "1.0°C 关注"],
    [2.2, "#ef4444", "2.2°C 告警"],
  ]) {
    if (thr >= minVal && thr <= maxVal) {
      const y = yOf(thr);
      trendChartEl.appendChild(
        createSvg(ns, "line", {
          x1: padL,
          y1: y,
          x2: W - padR,
          y2: y,
          stroke: color,
          "stroke-opacity": "0.55",
          "stroke-dasharray": "5 4",
          "stroke-width": "1.2",
        })
      );
      const t = createSvg(ns, "text", { x: W - padR - 66, y: y - 5, fill: color, "font-size": "10.5" });
      t.textContent = label;
      trendChartEl.appendChild(t);
    }
  }

  const coords = points.map((p, i) => [xOf(i), yOf(p.delta)]);
  if (coords.length >= 2) {
    const dStr = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    trendChartEl.appendChild(
      createSvg(ns, "path", {
        d: dStr,
        fill: "none",
        stroke: "#0f766e",
        "stroke-width": "2.6",
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      })
    );
  }

  points.forEach((rec, i) => {
    const [cx, cy] = coords[i];
    const color = rec.delta >= 2.2 ? "#ef4444" : rec.delta >= 1.0 ? "#f59e0b" : "#16a34a";
    const isActive =
      (rec.npy_path && rec.npy_path === store.activeReplayPath) ||
      (rec.archive_id && store.importedArchive?.id === rec.archive_id);
    const circle = createSvg(ns, "circle", {
      cx: cx.toFixed(1),
      cy: cy.toFixed(1),
      r: isActive ? "6" : "4.5",
      fill: color,
      stroke: "#ffffff",
      "stroke-width": "2",
      style: "cursor:pointer",
    });
    const tip = document.createElementNS(ns, "title");
    const prefix = rec.semi ? "≈" : "";
    const tag = rec.group ? `[${rec.group}]` : rec.seq ? `[存档#${rec.seq}]` : "";
    tip.textContent = `${fmtTime(rec.time)} ${tag} ${prefix}ΔT ${fmtDelta(rec.delta)}（点击复盘）`;
    circle.appendChild(tip);
    circle.addEventListener("click", () => openRecordForReplay(rec));
    trendChartEl.appendChild(circle);
  });
}

/** 患者档案页专属 SQLite 纵向 ΔT 随访折线图（dsh 四级参考线：-0.6 / +0.6 / +2.2 / +2.55°C）。 */
export function renderPatientTrendChart(patientLabel, measurementsDesc) {
  if (!patientTrendChartEl) return;
  const ns = "http://www.w3.org/2000/svg";
  patientTrendChartEl.replaceChildren();

  const points = [...(measurementsDesc || [])]
    .map((item) => ({ ...item, _dt: pickMeasureDelta(item?.metrics) }))
    .filter((item) => item._dt.value !== null)
    .sort((a, b) => String(a.captured_at || "").localeCompare(String(b.captured_at || "")));

  if (patientTrendTitleEl) {
    patientTrendTitleEl.textContent = patientLabel ? `患者随访 ΔT 趋势 · ${patientLabel}` : "患者随访 ΔT 趋势";
  }

  const W = 660;
  const H = 175;
  const padL = 42;
  const padR = 22;
  const padT = 18;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  if (points.length === 0) {
    if (patientTrendSummaryEl) patientTrendSummaryEl.textContent = "暂无可绘制的测量记录";
    const txt = createSvg(ns, "text", {
      x: W / 2,
      y: H / 2 + 4,
      "text-anchor": "middle",
      fill: "#7d909b",
      "font-size": "12.5",
    });
    txt.textContent = "该患者归档测量或导入检测存档后将在此展示纵向 ΔT 随访趋势";
    patientTrendChartEl.appendChild(txt);
    return;
  }

  const deltas = points.map((p) => p._dt.value);
  const anyApprox = points.some((p) => p._dt.approx);
  const prefix = anyApprox ? "≈" : "";
  if (patientTrendSummaryEl) {
    const semiHint = anyApprox ? "（含半定量存档）" : "";
    if (points.length === 1) {
      patientTrendSummaryEl.textContent = `已记录 1 次 · 最新 ${prefix}ΔT ${fmtDelta(deltas[0])}${semiHint}`;
    } else {
      const diff = deltas[deltas.length - 1] - deltas[deltas.length - 2];
      const arrow = diff >= 0.35 ? "↑ 较上次升高" : diff <= -0.35 ? "↓ 较上次回落" : "→ 较上次平稳";
      patientTrendSummaryEl.textContent = `共 ${points.length} 次随访 · ${arrow}（${diff >= 0 ? "+" : ""}${diff.toFixed(2)}°C）${semiHint}`;
    }
  }

  const maxVal = Math.max(3.0, ...deltas.map((d) => d + 0.4));
  const minVal = Math.min(-1.0, ...deltas.map((d) => d - 0.3));
  const yOf = (v) => padT + ((maxVal - v) / Math.max(1.0, maxVal - minVal)) * plotH;
  const xOf = (i) => (points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW);

  for (const [thr, color, label, dy] of [
    [-0.6, "#0284c7", "-0.6°C 低温", 11],
    [0.6, "#16a34a", "+0.6°C 可疑", -4],
    [2.2, "#f59e0b", "+2.2°C 预警", 11],
    [2.55, "#ef4444", "+2.55°C E002", -4],
  ]) {
    if (thr >= minVal && thr <= maxVal) {
      const y = yOf(thr);
      patientTrendChartEl.appendChild(
        createSvg(ns, "line", {
          x1: padL,
          y1: y,
          x2: W - padR,
          y2: y,
          stroke: color,
          "stroke-opacity": "0.5",
          "stroke-dasharray": "4 4",
          "stroke-width": "1.1",
        })
      );
      const t = createSvg(ns, "text", {
        x: W - padR - 76,
        y: y + dy,
        fill: color,
        "font-size": "10",
        "paint-order": "stroke",
        stroke: "var(--surface-2)",
        "stroke-width": "3",
        "stroke-linejoin": "round",
      });
      t.textContent = label;
      patientTrendChartEl.appendChild(t);
    }
  }

  const coords = points.map((p, i) => [xOf(i), yOf(p._dt.value)]);
  if (coords.length >= 2) {
    const dStr = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    patientTrendChartEl.appendChild(
      createSvg(ns, "path", {
        d: dStr,
        fill: "none",
        stroke: "#0f766e",
        "stroke-width": "2.6",
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      })
    );
  }

  points.forEach((item, i) => {
    const [cx, cy] = coords[i];
    const v = item._dt.value;
    const lv = item.rule_result?.level;
    const color =
      lv === "high" || v >= 2.2
        ? "#ef4444"
        : lv === "suspicious" || v >= 0.6
        ? "#f59e0b"
        : lv === "cold" || v < -0.6
        ? "#0284c7"
        : "#16a34a";
    const imgUrl = item.screenshot_url || item.raw_image_url || "";
    const circle = createSvg(ns, "circle", {
      cx: cx.toFixed(1),
      cy: cy.toFixed(1),
      r: "5",
      fill: color,
      stroke: "#ffffff",
      "stroke-width": "2",
      style: imgUrl ? "cursor:pointer" : "cursor:default",
    });
    const tip = document.createElementNS(ns, "title");
    const pfx = item._dt.approx ? "≈" : "";
    tip.textContent = `${fmtTime(item.captured_at)} · ${item.measurement_id} · ${pfx}ΔT ${fmtDelta(v)} (${item.rule_result?.label || ""})${imgUrl ? "（点击查看截图）" : ""}`;
    circle.appendChild(tip);
    if (imgUrl) {
      circle.addEventListener("click", () => window.open(imgUrl, "_blank", "noopener"));
    }
    patientTrendChartEl.appendChild(circle);

    const lbl = createSvg(ns, "text", {
      x: cx.toFixed(1),
      y: String(H - 8),
      "text-anchor": "middle",
      fill: "#64748b",
      "font-size": "10",
    });
    lbl.textContent = `#${i + 1}`;
    patientTrendChartEl.appendChild(lbl);
  });
}

export async function replayRecord(rec) {
  if (!sendActionRef) return;
  const res = await sendActionRef("/api/replay", {
    npy_path: rec.npy_path,
    wound_px: rec.wound_px,
    ref_px: rec.ref_px,
  });
  if (res && res.ok) {
    store.activeReplayPath = rec.npy_path || "";
    store.importedArchive = null;
    store.importedMeasurement = null;
    store.importedAnalysis = null;
    if (setActivePageRef) setActivePageRef("screen");
    showToast(`已回载历史温度帧：${(rec.npy_path || "").split(/[\\/]/).pop()}`);
  } else {
    showToast(res?.error || "回载历史帧失败", true);
  }
}

async function openRecordForReplay(rec) {
  if (rec && rec.npy_path) {
    await replayRecord(rec);
    return;
  }
  const archiveId = rec?.archive_id || (rec?.id && /^\d{8}_\d{6}$/.test(rec.id) ? rec.id : "");
  if (archiveId && loadArchiveByIdRef) {
    const ok = await loadArchiveByIdRef(archiveId);
    if (ok && setActivePageRef) setActivePageRef("screen");
    return;
  }
  showToast("该记录未绑定可回载的热像文件", true);
}

function updateArchivePickCount() {
  const n = archivePickListEl ? archivePickListEl.querySelectorAll("input:checked").length : 0;
  if (archivePickCountEl) archivePickCountEl.textContent = `已选 ${n} 条`;
}

function selectedArchiveTrendPoints() {
  const ids = new Set([...(archivePickListEl?.querySelectorAll("input:checked") || [])].map((c) => c.value));
  return activeTrendSourceItems
    .filter((a) => ids.has(a.id))
    .map((a) => ({ ...a, deltaVal: numOrNull(a.delta) }))
    .filter((p) => p.deltaVal !== null);
}

export function syncTrendPatients(patients) {
  trendPatientsCache = Array.isArray(patients) ? patients : [];
  if (!archiveSourceSelectEl) return;
  const prev = archiveSourceSelectEl.value || activeTrendSourceKey || "__archives__";
  archiveSourceSelectEl.replaceChildren();

  const archOpt = document.createElement("option");
  archOpt.value = "__archives__";
  archOpt.textContent = `检测存档（全部 ${archiveTrendItems.length || 0} 条）`;
  archiveSourceSelectEl.appendChild(archOpt);

  for (const p of trendPatientsCache) {
    const opt = document.createElement("option");
    opt.value = `patient:${p.patient_ref}`;
    opt.textContent = `${p.display_name || p.patient_ref} (${p.patient_ref} · ${p.measurement_count || 0}次)`;
    archiveSourceSelectEl.appendChild(opt);
  }

  if ([...archiveSourceSelectEl.options].some((o) => o.value === prev)) {
    archiveSourceSelectEl.value = prev;
  } else {
    archiveSourceSelectEl.value = "__archives__";
    activeTrendSourceKey = "__archives__";
  }
}

export function renderArchiveTrendChart() {
  if (!archiveTrendChartEl) return;
  const ns = "http://www.w3.org/2000/svg";
  archiveTrendChartEl.replaceChildren();
  const points = selectedArchiveTrendPoints();
  const W = 660;
  const H = 200;
  const padL = 38;
  const padR = 20;
  const padT = 18;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  if (points.length === 0) {
    const txt = createSvg(ns, "text", {
      x: W / 2,
      y: H / 2 + 4,
      "text-anchor": "middle",
      fill: "#7d909b",
      "font-size": "13",
    });
    txt.textContent = "勾选左侧至少 1 条含 ΔT 的检测存档即可生成随访曲线";
    archiveTrendChartEl.appendChild(txt);
    if (archiveTrendSummaryEl) archiveTrendSummaryEl.textContent = "";
    return;
  }

  const maxVal = Math.max(3.2, ...points.map((p) => p.deltaVal + 0.4));
  const minVal = Math.min(0.0, ...points.map((p) => p.deltaVal - 0.2));
  const yOf = (v) => padT + ((maxVal - v) / Math.max(0.5, maxVal - minVal)) * plotH;
  const xOf = (i) => (points.length === 1 ? padL + plotW / 2 : padL + (i / (points.length - 1)) * plotW);
  const coords = points.map((p, i) => [xOf(i), yOf(p.deltaVal)]);
  const thrLabels = [];

  for (const [thr, color, label] of [
    [1.0, "#f59e0b", "1.0°C 关注"],
    [2.2, "#ef4444", "2.2°C 告警"],
  ]) {
    if (thr >= minVal && thr <= maxVal) {
      const y = yOf(thr);
      archiveTrendChartEl.appendChild(
        createSvg(ns, "line", {
          x1: padL,
          y1: y,
          x2: W - padR,
          y2: y,
          stroke: color,
          "stroke-opacity": "0.55",
          "stroke-dasharray": "5 4",
          "stroke-width": "1.2",
        })
      );
      const nearY = coords.filter(([x]) => x > W - padR - 84).map(([, cy]) => cy);
      const busyAbove = nearY.some((cy) => cy < y && y - cy < 15);
      const busyBelow = nearY.some((cy) => cy >= y && cy - y < 17);
      const yText = busyAbove && !busyBelow ? y + 13 : y - 5;
      const t = createSvg(ns, "text", {
        x: W - padR - 66,
        y: yText,
        fill: color,
        "font-size": "10.5",
        "paint-order": "stroke",
        stroke: "var(--surface-2)",
        "stroke-width": "3.5",
        "stroke-linejoin": "round",
      });
      t.textContent = label;
      thrLabels.push(t);
    }
  }

  if (coords.length >= 2) {
    const dStr = coords.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    archiveTrendChartEl.appendChild(
      createSvg(ns, "path", {
        d: dStr,
        fill: "none",
        stroke: "#0f766e",
        "stroke-width": "2.6",
        "stroke-linejoin": "round",
        "stroke-linecap": "round",
      })
    );
  }
  thrLabels.forEach((t) => archiveTrendChartEl.appendChild(t));

  points.forEach((p, i) => {
    const [cx, cy] = coords[i];
    const color = p.deltaVal >= 2.2 ? "#ef4444" : p.deltaVal >= 1.0 ? "#f59e0b" : "#16a34a";
    const imgUrl = p.has_screenshot ? p.screenshot_url : p.has_raw_image ? p.raw_image_url : "";
    const circle = createSvg(ns, "circle", {
      cx: cx.toFixed(1),
      cy: cy.toFixed(1),
      r: "4.5",
      fill: color,
      stroke: "#ffffff",
      "stroke-width": "2",
      style: imgUrl ? "cursor:pointer" : "cursor:default",
    });
    const tip = document.createElementNS(ns, "title");
    const prefix = p.has_temperature ? "" : "≈";
    const maxStr = p.osd_max ?? p.frame_max ?? "—";
    tip.textContent = `第${p.seq}次保存 · ${String(p.saved_at || p.id || "").replace("T", " ")} · ${prefix}ΔT ${fmtDelta(p.deltaVal)} · Max ${maxStr}°C${imgUrl ? "（点击查看截图）" : ""}`;
    circle.appendChild(tip);
    if (imgUrl) {
      circle.addEventListener("click", () => window.open(imgUrl, "_blank", "noopener"));
    }
    archiveTrendChartEl.appendChild(circle);

    const lbl = createSvg(ns, "text", {
      x: cx.toFixed(1),
      y: String(H - 8),
      "text-anchor": "middle",
      fill: "#7d909b",
      "font-size": "9.5",
    });
    lbl.textContent = `#${p.seq}`;
    archiveTrendChartEl.appendChild(lbl);
  });

  if (archiveTrendSummaryEl) {
    const first = points[0];
    const last = points[points.length - 1];
    const diff = last.deltaVal - first.deltaVal;
    const allReal = points.every((p) => p.has_temperature);
    const prefix = allReal ? "" : "≈";
    const note = allReal ? "实测温度口径。" : "半定量口径，仅供趋势复盘。";
    const srcText = activeTrendSourceKey.startsWith("patient:") ? `${activeTrendSourceLabel} · ` : "";
    archiveTrendSummaryEl.textContent =
      points.length >= 2
        ? `${srcText}已选 ${points.length} 条记录：${prefix}ΔT 从 ${fmtDelta(first.deltaVal)}（${first.short_label || `第${first.seq}次`}）到 ${fmtDelta(last.deltaVal)}（${last.short_label || `第${last.seq}次`}），变化 ${diff >= 0 ? "+" : ""}${diff.toFixed(2)} °C。${note}`
        : `${srcText}已选 1 条记录（${first.short_label || `第${first.seq}次`}）：${prefix}ΔT ${fmtDelta(first.deltaVal)}。再勾选其他记录即可对比趋势。`;
  }
}

function renderActiveTrendPickList() {
  if (!archivePickListEl) return;
  const prevChecked = new Set([...archivePickListEl.querySelectorAll("input:checked")].map((c) => c.value));
  const checkAll = !archiveTrendInitialized || archiveSourceInitKey !== activeTrendSourceKey;
  archivePickListEl.replaceChildren();
  if (!activeTrendSourceItems.length) {
    const empty = document.createElement("p");
    empty.className = "empty-note";
    empty.textContent = activeTrendSourceKey.startsWith("patient:")
      ? "该患者暂无已归档的测量记录。可到“患者档案”页为其导入检测存档。"
      : "暂无检测存档记录。请确认检测存档目录下存在已保存档案。";
    archivePickListEl.appendChild(empty);
  } else {
    archiveTrendInitialized = true;
    archiveSourceInitKey = activeTrendSourceKey;
    for (const a of activeTrendSourceItems) {
      const row = document.createElement("label");
      row.className = "patient-pick-row";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = a.id;
      cb.checked = checkAll ? true : prevChecked.has(a.id);
      cb.addEventListener("change", () => {
        updateArchivePickCount();
        renderArchiveTrendChart();
      });

      const main = document.createElement("div");
      main.className = "list-card-main";
      const title = document.createElement("strong");
      title.textContent = a.title_label || `第${a.seq}次保存`;
      const sub = document.createElement("small");
      const dt = numOrNull(a.delta);
      const prefix = a.has_temperature ? "" : "≈";
      const maxStr = a.osd_max ?? a.frame_max ?? "—";
      const timeStr = String(a.saved_at || a.id || "").replace("T", " ").slice(0, 19);
      sub.textContent = `${timeStr} · ${dt !== null ? `${prefix}ΔT ${fmtDelta(dt)}` : "ΔT —"} · Max ${maxStr}°C`;
      main.append(title, sub);

      row.append(cb, main);
      archivePickListEl.appendChild(row);
    }
  }
  updateArchivePickCount();
  renderArchiveTrendChart();
}

export async function loadArchiveTrendList() {
  if (!archivePickListEl) return;
  try {
    const res = await getJson("/api/clinic/archives");
    const list = res && res.ok && Array.isArray(res.archives) ? res.archives : [];
    archiveTrendItems = list
      .slice()
      .sort((a, b) => String(a.saved_at || a.id || "").localeCompare(String(b.saved_at || b.id || "")));
  } catch (_err) {
    archiveTrendItems = [];
  }

  syncTrendPatients(trendPatientsCache);
  activeTrendSourceKey = archiveSourceSelectEl?.value || "__archives__";

  if (activeTrendSourceKey.startsWith("patient:")) {
    const ref = activeTrendSourceKey.slice("patient:".length);
    const pObj = trendPatientsCache.find((p) => p.patient_ref === ref);
    activeTrendSourceLabel = pObj ? `${pObj.display_name || pObj.patient_ref} (${ref})` : ref;
    if (archiveTrendTagEl) archiveTrendTagEl.textContent = `患者随访 · ${pObj?.display_name || ref}`;
    try {
      const hRes = await getJson(`/api/clinic/patient/history?patient_ref=${encodeURIComponent(ref)}`);
      const rows = (hRes && hRes.ok && Array.isArray(hRes.measurements) ? hRes.measurements : [])
        .slice()
        .sort((a, b) => String(a.captured_at || "").localeCompare(String(b.captured_at || "")));
      activeTrendSourceItems = rows.map((item, idx) => {
        const dtInfo = pickMeasureDelta(item.metrics);
        return {
          id: item.measurement_id,
          seq: idx + 1,
          title_label: `${pObj?.display_name || ref} · 第${idx + 1}次`,
          short_label: `第${idx + 1}次`,
          saved_at: item.captured_at,
          delta: dtInfo.value,
          wound_mean: numOrNull(item.metrics?.t_wound_mean_c) ?? numOrNull(item.metrics?.estimated_t_wound_mean_c),
          ref_mean: numOrNull(item.metrics?.t_ref_far_c) ?? numOrNull(item.metrics?.estimated_t_ref_far_c),
          frame_max: numOrNull(item.metrics?.t_max_c),
          has_temperature: !dtInfo.approx && dtInfo.value !== null,
          archive_id: item.archive_id || "",
          has_screenshot: Boolean(item.has_screenshot),
          has_raw_image: Boolean(item.has_raw_image),
          screenshot_url: item.screenshot_url || "",
          raw_image_url: item.raw_image_url || "",
        };
      });
    } catch (_err) {
      activeTrendSourceItems = [];
    }
  } else {
    activeTrendSourceLabel = "检测存档";
    if (archiveTrendTagEl) archiveTrendTagEl.textContent = "半定量 · 检测存档";
    activeTrendSourceItems = archiveTrendItems.map((a) => ({
      ...a,
      title_label: `第${a.seq}次保存`,
      short_label: `第${a.seq}次`,
    }));
  }

  renderActiveTrendPickList();
  syncTrendBadge();
  syncLabSourceOptions();
  renderLabBoxes();
}

function setAllArchivePicks(checked) {
  if (!archivePickListEl) return;
  for (const cb of archivePickListEl.querySelectorAll('input[type="checkbox"]')) {
    cb.checked = checked;
  }
  updateArchivePickCount();
  renderArchiveTrendChart();
}

function importedEntrySignature() {
  if (store.importedArchive?.id) return `archive:${store.importedArchive.id}`;
  if (store.importedMeasurement?.measurement_id) return `json:${store.importedMeasurement.measurement_id}`;
  return "";
}

function syncLabSourceOptions() {
  if (!labSourceSelectEl) return;
  const prev = labSourceSelectEl.value;
  const opts = [];
  if (lastCanLiveSave) {
    opts.push({ value: "live", label: "当前实时温度帧（16-bit 实测）" });
  }
  if (store.importedArchive?.id) {
    const a = store.importedArchive;
    const dt = numOrNull(a.state?.delta);
    opts.push({
      value: `archive:${a.id}`,
      label: `当前导入 · 检测存档 #${a.seq ?? "—"}（≈ΔT ${dt !== null ? fmtDelta(dt) : "—"}）`,
    });
  } else if (store.importedMeasurement) {
    const m = store.importedMeasurement;
    const dt = numOrNull(m.metrics?.delta_t_c);
    opts.push({
      value: "imported",
      label: `当前导入 JSON（${m.measurement_id || "未命名"} · ΔT ${dt !== null ? fmtDelta(dt) : "—"}）`,
    });
  }
  if (activeTrendSourceKey.startsWith("patient:")) {
    for (const item of [...activeTrendSourceItems].reverse()) {
      const dt = numOrNull(item.delta);
      const prefix = item.has_temperature ? "" : "≈";
      const tStr = String(item.saved_at || "").replace("T", " ").slice(0, 16);
      opts.push({
        value: `pmeas:${item.id}`,
        label: `${item.title_label} · ${tStr} · ${prefix}ΔT ${dt !== null ? fmtDelta(dt) : "—"}`,
      });
    }
  }
  const archivesDesc = [...archiveTrendItems].sort((a, b) => String(b.saved_at || b.id || "").localeCompare(String(a.saved_at || a.id || "")));
  for (const a of archivesDesc) {
    const val = `archive:${a.id}`;
    if (opts.some((o) => o.value === val)) continue;
    const dt = numOrNull(a.delta);
    const prefix = a.has_temperature ? "" : "≈";
    const tStr = String(a.saved_at || a.id || "").replace("T", " ").slice(0, 16);
    opts.push({
      value: val,
      label: `检测存档 #${a.seq} · ${tStr} · ${prefix}ΔT ${dt !== null ? fmtDelta(dt) : "—"}`,
    });
  }

  labSourceSelectEl.replaceChildren();
  if (opts.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "暂无可归档数据（请先开始采集或导入存档）";
    labSourceSelectEl.appendChild(opt);
    labSourceSelectEl.disabled = true;
  } else {
    labSourceSelectEl.disabled = false;
    for (const item of opts) {
      const opt = document.createElement("option");
      opt.value = item.value;
      opt.textContent = item.label;
      labSourceSelectEl.appendChild(opt);
    }
    if (prev && opts.some((o) => o.value === prev)) {
      labSourceSelectEl.value = prev;
    } else {
      labSourceSelectEl.value = opts[0].value;
    }
  }
  updateLabButtonState();
}

function updateLabButtonState() {
  if (!saveLabBtn) return;
  const src = labSourceSelectEl?.value || "";
  if (src === "live") {
    saveLabBtn.disabled = !lastCanLiveSave;
    saveLabBtn.textContent = "按当前分组归档这一帧（实测）";
    if (labHintEl) labHintEl.textContent = "将写入 data/records.csv 与 .npy 温度矩阵，用于实测重复性验收。";
  } else if (src === "imported" || src.startsWith("archive:") || src.startsWith("pmeas:")) {
    saveLabBtn.disabled = false;
    saveLabBtn.textContent = "记入当前分组统计（半定量）";
    if (labHintEl) labHintEl.textContent = "当前无实时 16-bit 温度帧；点击后会按半定量口径记入本机分组统计，不修改原始存档。";
  } else {
    saveLabBtn.disabled = true;
    saveLabBtn.textContent = "按当前分组归档这一帧";
    if (labHintEl) labHintEl.textContent = "请先在“实时筛查”启动温度采集，或确保检测存档目录下已有记录。";
  }
}

export function syncLabControls(canLiveSave) {
  const nextLive = Boolean(canLiveSave);
  const nextImpKey = importedEntrySignature();
  const changed = nextLive !== lastCanLiveSave || nextImpKey !== lastImportedKey;
  lastCanLiveSave = nextLive;
  lastImportedKey = nextImpKey;
  if (changed || (labSourceSelectEl && labSourceSelectEl.options.length === 0)) {
    syncLabSourceOptions();
  } else {
    updateLabButtonState();
  }
}

function renderGroupStatsRows(groups) {
  groupStatsEl.replaceChildren();
  const entries = Object.entries(groups || {});
  if (entries.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-note";
    empty.textContent = archiveTrendItems.length
      ? "尚未添加分组样本。从下方选择检测存档与实验分组（可填 NTC 实测 ΔT），点击“记入当前分组统计”即可自动计算极差。"
      : "暂无实验归档数据。采集稳定温度帧后点击“归档记录”即可自动统计分组极差。";
    groupStatsEl.appendChild(empty);
    return;
  }
  for (const [gName, st] of entries) {
    const row = document.createElement("div");
    row.className = "group-row";
    const left = document.createElement("span");
    const ntcPart = st.ntc_mae !== null && st.ntc_mae !== undefined ? ` · NTC 误差 ${st.ntc_mae.toFixed(2)}°C` : "";
    left.textContent = `${gName} (n=${st.count}) 均 ${st.mean >= 0 ? "+" : ""}${st.mean.toFixed(2)}°C${ntcPart}`;
    const right = document.createElement("span");
    if (st.repeatability_ok === null || st.repeatability_ok === undefined) {
      right.className = "group-badge";
      right.textContent = "单次";
    } else if (st.repeatability_ok) {
      right.className = "group-badge is-ok";
      right.textContent = `极差 ${st.spread.toFixed(2)}°C 达标`;
    } else {
      right.className = "group-badge is-warn";
      right.textContent = `极差 ${st.spread.toFixed(2)}°C >0.3`;
    }
    row.append(left, right);
    groupStatsEl.appendChild(row);
  }
}

function renderLocalLabEntries() {
  if (!labLocalWrapEl || !labLocalListEl) return;
  const show = lastMeasuredTotal === 0 && localLabEntries.length > 0;
  labLocalWrapEl.hidden = !show;
  labLocalListEl.replaceChildren();
  if (!show) return;
  for (const item of [...localLabEntries].reverse()) {
    const row = document.createElement("div");
    row.className = "lab-local-item";
    const info = document.createElement("span");
    const ntcStr = item.ntc_delta !== null && item.ntc_delta !== undefined ? ` · NTC ${item.ntc_delta}°C` : "";
    info.textContent = `[${item.group}] ${item.label} · ≈ΔT ${fmtDelta(item.delta)}${ntcStr}`;
    const del = document.createElement("button");
    del.type = "button";
    del.className = "mini-btn lab-local-del";
    del.textContent = "移除";
    del.addEventListener("click", () => {
      localLabEntries = localLabEntries.filter((x) => x.entry_id !== item.entry_id);
      persistLocalLabEntries();
      renderLabBoxes();
      showToast("已移除该分组样本");
    });
    row.append(info, del);
    labLocalListEl.appendChild(row);
  }
}

function renderLabBoxes() {
  const realData = store.lastRecordsData;
  const hasReal = lastMeasuredTotal > 0 && realData && Array.isArray(realData.records);

  // 1) 纵向 ΔT 变化趋势
  if (hasReal) {
    if (trendCardTagEl) trendCardTagEl.textContent = "实测";
    historyCountEl.textContent = `${lastMeasuredTotal} 条`;
    if (realData.trend) {
      trendSummaryEl.textContent = realData.trend.summary;
      trendSummaryEl.classList.toggle("is-alert", Boolean(realData.trend.alert));
    }
    renderTrendChart(realData.records || []);
  } else if (localLabEntries.length > 0) {
    const active = getActiveLabSource();
    if (trendCardTagEl) trendCardTagEl.textContent = "分组录入 · 半定量";
    historyCountEl.textContent = `${localLabEntries.length} 条`;
    trendSummaryEl.textContent = active.trend.summary;
    trendSummaryEl.classList.toggle("is-alert", Boolean(active.trend.alert));
    renderTrendChart(
      active.rows.map((r) => ({ ...r, semi: true }))
    );
  } else if (archiveTrendItems.length > 0) {
    const archRowsAsc = archiveTrendItems
      .filter((a) => numOrNull(a.delta) !== null)
      .map((a) => ({
        time: a.saved_at || a.id,
        delta: Number(a.delta),
        seq: a.seq,
        archive_id: a.id,
        semi: !a.has_temperature,
      }));
    const archTrend = computeTrendSummary(archRowsAsc, true);
    if (trendCardTagEl) trendCardTagEl.textContent = "半定量 · 检测存档";
    historyCountEl.textContent = `${archRowsAsc.length} 条`;
    trendSummaryEl.textContent = archTrend.summary;
    trendSummaryEl.classList.toggle("is-alert", Boolean(archTrend.alert));
    renderTrendChart([...archRowsAsc].reverse());
  } else {
    if (trendCardTagEl) trendCardTagEl.textContent = "实测";
    historyCountEl.textContent = "0 条";
    trendSummaryEl.textContent = "尚无足够历史记录（至少保存 2 次以追踪趋势）";
    trendSummaryEl.classList.remove("is-alert");
    renderTrendChart([]);
  }

  // 2) 分组重复性与快速录入
  if (hasReal) {
    if (groupStatsTagEl) groupStatsTagEl.textContent = "实测验收统计";
    renderGroupStatsRows(realData.groups || {});
  } else if (localLabEntries.length > 0) {
    if (groupStatsTagEl) groupStatsTagEl.textContent = "半定量分组统计（本机）";
    const active = getActiveLabSource();
    renderGroupStatsRows(active.groups);
  } else {
    if (groupStatsTagEl) groupStatsTagEl.textContent = "方案第 6 节验收";
    renderGroupStatsRows({});
  }
  renderLocalLabEntries();

  // 3) 历史归档 · 点击回载离线复盘
  historyListEl.replaceChildren();
  if (hasReal) {
    if (historyListTitleEl) historyListTitleEl.textContent = "历史归档 · 点击回载 .npy 离线复盘";
    if (historyListSubEl) historyListSubEl.textContent = "回载后自动切回热像视口";
    const recs = (realData.records || []).slice(0, 18);
    for (const rec of recs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `list-card-btn ${rec.npy_path && rec.npy_path === store.activeReplayPath ? "is-active" : ""}`;
      const main = document.createElement("div");
      main.className = "list-card-main";
      const title = document.createElement("strong");
      title.textContent = `[${rec.group}]  ${fmtTime(rec.time)}`;
      const sub = document.createElement("small");
      const areaStr = rec.hot_area_mm2 ? ` · 面积 ${rec.hot_area_mm2}mm²` : "";
      const ntcStr = rec.ntc_delta !== null && rec.ntc_delta !== undefined ? ` · NTC ${rec.ntc_delta}°C` : "";
      sub.textContent = `L=${rec.distance_mm}mm · ${rec.frames_averaged}帧${areaStr}${ntcStr}`;
      main.append(title, sub);

      const pill = document.createElement("span");
      pill.className = `gate-pill ${rec.delta >= 2.2 ? "is-block" : rec.delta >= 1.0 ? "is-warn" : "is-pass"}`;
      pill.textContent = `${fmtDelta(rec.delta)} · 复盘`;
      btn.append(main, pill);
      btn.addEventListener("click", () => replayRecord(rec));
      historyListEl.appendChild(btn);
    }
  } else if (archiveTrendItems.length > 0) {
    if (historyListTitleEl) historyListTitleEl.textContent = "历史检测存档 · 点击回载热像复盘";
    if (historyListSubEl) historyListSubEl.textContent = "无 .npy 文件时展示检测存档（回载后切回热像视口）";
    const archDesc = [...archiveTrendItems].sort((a, b) => String(b.saved_at || b.id || "").localeCompare(String(a.saved_at || a.id || "")));
    for (const a of archDesc) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `list-card-btn ${store.importedArchive?.id === a.id ? "is-active" : ""}`;
      const main = document.createElement("div");
      main.className = "list-card-main";
      const title = document.createElement("strong");
      title.textContent = `检测存档 #${a.seq} · ${String(a.saved_at || a.id || "").replace("T", " ")}`;
      const sub = document.createElement("small");
      const maxStr = a.osd_max ?? a.frame_max ?? "—";
      const patStr = a.pattern ? ` · ${a.pattern}` : "";
      sub.textContent = `Max ${maxStr}°C${patStr}`;
      main.append(title, sub);

      const dt = numOrNull(a.delta);
      const pill = document.createElement("span");
      pill.className = `gate-pill ${dt !== null && dt >= 2.2 ? "is-block" : dt !== null && dt >= 1.0 ? "is-warn" : "is-pass"}`;
      pill.textContent = dt !== null ? `≈${fmtDelta(dt)} · 复盘` : "查看复盘";
      btn.append(main, pill);
      btn.addEventListener("click", () => openRecordForReplay({ archive_id: a.id }));
      historyListEl.appendChild(btn);
    }
  } else {
    if (historyListTitleEl) historyListTitleEl.textContent = "历史归档 · 点击回载 .npy 离线复盘";
    if (historyListSubEl) historyListSubEl.textContent = "回载后自动切回热像视口";
    const empty = document.createElement("p");
    empty.className = "empty-note";
    empty.textContent = "暂无 .npy 历史归档文件或检测存档";
    historyListEl.appendChild(empty);
  }
}

export async function loadRecords(notify = false) {
  try {
    const data = await getJson("/api/records");
    if (!data || !data.ok) return;
    store.lastRecordsData = data;
    lastMeasuredTotal = Number(data.total || 0);
    syncTrendBadge();
    renderLabBoxes();
    if (notify) showToast("已刷新历史记录与验收统计");
  } catch (_err) {
    if (notify) showToast("刷新历史记录失败", true);
  }
}

function getExportableStats() {
  const active = getActiveLabSource();
  if (active.mode === "real" || active.mode === "local") {
    return active;
  }
  if (archiveTrendItems.length > 0) {
    const rows = archiveTrendItems
      .filter((a) => numOrNull(a.delta) !== null)
      .map((a) => ({
        time: a.saved_at || a.id,
        group: "检测存档（半定量）",
        delta: Number(a.delta),
        wound_mean: a.wound_mean,
        ref_mean: a.ref_mean,
        ntc_delta: null,
        label: `检测存档 #${a.seq}`,
      }));
    return {
      mode: "archive",
      rows,
      groups: computeGroupStats(rows),
    };
  }
  return { mode: "empty", rows: [], groups: {} };
}

function buildMarkdownReport() {
  const exp = getExportableStats();
  if (!exp.rows.length) return "";
  const titleSuffix = exp.mode === "real" ? "实测" : exp.mode === "local" ? "半定量分组" : "检测存档 · 半定量";
  const lines = [
    `### 创口温差初筛 — 课程验收重复性统计表（${titleSuffix}）`,
    "",
    "| 实验分组 | 样本数 N | ΔT 均值 (°C) | 标准差 SD (°C) | 极差 Spread (°C) | 重复性判定 (≤0.30°C) | NTC 平均偏差 (°C) |",
    "|---|---:|---:|---:|---:|---|---:|",
  ];
  for (const [gName, st] of Object.entries(exp.groups || {})) {
    const verdict =
      st.repeatability_ok === null || st.repeatability_ok === undefined ? "单次测量" : st.repeatability_ok ? "达标" : "超差";
    const ntc = st.ntc_mae !== null && st.ntc_mae !== undefined ? st.ntc_mae.toFixed(2) : "—";
    lines.push(
      `| ${gName} | ${st.count} | ${st.mean >= 0 ? "+" : ""}${st.mean.toFixed(2)} | ${st.sd.toFixed(3)} | ${st.spread.toFixed(2)} | ${verdict} | ${ntc} |`
    );
  }
  return lines.join("\n");
}

export function exportRecordsCsv() {
  if (lastMeasuredTotal > 0) {
    const link = document.createElement("a");
    link.href = `/api/records.csv?t=${Date.now()}`;
    link.download = "chuangkou_records.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast("已开始下载 CSV 归档记录");
    return;
  }
  const exp = getExportableStats();
  if (!exp.rows.length) {
    showToast("暂无可导出的记录，请先归档或录入数据", true);
    return;
  }
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["time", "source_type", "label", "group", "wound_mean_c", "ref_mean_c", "delta_t_c", "ntc_delta_c"];
  const lines = [header.join(",")];
  for (const r of exp.rows) {
    lines.push(
      [
        r.time || "",
        exp.mode === "local" ? "半定量分组" : "检测存档(半定量)",
        r.label || (r.seq ? `检测存档 #${r.seq}` : ""),
        r.group || "日常初筛",
        r.wound_mean ?? "",
        r.ref_mean ?? "",
        r.delta ?? "",
        r.ntc_delta ?? "",
      ]
        .map(esc)
        .join(",")
    );
  }
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = exp.mode === "local" ? "chuangkou_lab_groups.csv" : "chuangkou_archives.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`已导出 ${exp.rows.length} 条${exp.mode === "local" ? "分组统计" : "检测存档"}记录`);
}

export async function copyMarkdownTable() {
  await loadRecords(false);
  const md = buildMarkdownReport();
  if (!md) {
    showToast("暂无可导出的验收记录，请先归档数据", true);
    return;
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(md);
    } else {
      const ta = document.createElement("textarea");
      ta.value = md;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast("已复制 Markdown 验收统计表到剪贴板");
  } catch (_err) {
    showToast("剪贴板写入受限，请使用“下载 CSV”", true);
  }
}

export async function doSave() {
  const ntcRaw = ntcDeltaEl ? ntcDeltaEl.value.trim() : "";
  const payload = {
    group: expGroupEl ? expGroupEl.value : "日常初筛",
    ntc_delta: ntcRaw === "" ? null : Number(ntcRaw),
  };
  const result = await postJson("/api/save", payload);
  if (result && result.ok) {
    showToast(`已归档 [${result.group}]（含 .npy 与 .png）`);
    loadRecords(false);
  } else {
    showToast(result?.error || "当前帧无法归档", true);
  }
}

export async function doSaveLab() {
  const src = labSourceSelectEl?.value || (lastCanLiveSave ? "live" : "");
  const group = (expGroupLabEl?.value || expGroupEl?.value || "日常初筛").trim() || "日常初筛";
  const ntcRaw = (ntcDeltaLabEl?.value ?? ntcDeltaEl?.value ?? "").trim();
  const ntcVal = ntcRaw === "" ? null : numOrNull(ntcRaw);
  if (ntcRaw !== "" && ntcVal === null) {
    showToast("NTC 实测 ΔT 请输入有效数字", true);
    return;
  }

  if (src === "live") {
    const result = await postJson("/api/save", { group, ntc_delta: ntcVal });
    if (result && result.ok) {
      showToast(`已归档 [${result.group}]（含 .npy 与 .png）`);
      loadRecords(false);
    } else {
      showToast(result?.error || "当前帧无法归档", true);
    }
    return;
  }

  if (src === "imported" && store.importedMeasurement) {
    const m = store.importedMeasurement;
    const dt = numOrNull(m.metrics?.delta_t_c);
    if (dt === null) {
      showToast("当前导入 JSON 缺少有效 ΔT 数值", true);
      return;
    }
    localLabEntries.push({
      entry_id: `imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: m.captured_at || new Date().toISOString().slice(0, 19),
      group,
      ntc_delta: ntcVal,
      delta: Math.round(dt * 100) / 100,
      wound_mean: numOrNull(m.metrics?.t_wound_mean_c),
      ref_mean: numOrNull(m.metrics?.t_ref_far_c),
      label: `JSON ${m.measurement_id || "导入"}`,
      archive_id: "",
      semi: true,
    });
    persistLocalLabEntries();
    renderLabBoxes();
    showToast(`已记入 [${group}]（半定量统计，共 ${localLabEntries.length} 条）`);
    return;
  }

  if (src.startsWith("pmeas:")) {
    const mid = src.slice("pmeas:".length);
    const item = activeTrendSourceItems.find((x) => x.id === mid);
    const dt = numOrNull(item?.delta);
    if (!item || dt === null) {
      showToast("所选患者测量缺少有效 ΔT 数值", true);
      return;
    }
    localLabEntries.push({
      entry_id: `pm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: item.saved_at || new Date().toISOString().slice(0, 19),
      group,
      ntc_delta: ntcVal,
      delta: Math.round(dt * 100) / 100,
      wound_mean: numOrNull(item.wound_mean),
      ref_mean: numOrNull(item.ref_mean),
      label: item.title_label || mid,
      archive_id: item.archive_id || "",
      seq: item.seq,
      semi: !item.has_temperature,
    });
    persistLocalLabEntries();
    renderLabBoxes();
    showToast(`已将 ${item.title_label || mid} 记入 [${group}]`);
    return;
  }

  if (src.startsWith("archive:")) {
    const aid = src.slice("archive:".length);
    const arch =
      archiveTrendItems.find((a) => a.id === aid) ||
      (store.importedArchive?.id === aid
        ? {
            id: store.importedArchive.id,
            seq: store.importedArchive.seq,
            saved_at: store.importedArchive.saved_at,
            delta: store.importedArchive.state?.delta,
            wound_mean: store.importedArchive.state?.wound?.mean,
            ref_mean: store.importedArchive.state?.ref?.mean,
          }
        : null);
    const dt = numOrNull(arch?.delta);
    if (!arch || dt === null) {
      showToast("所选检测存档缺少有效 ΔT 数值", true);
      return;
    }
    localLabEntries.push({
      entry_id: `arch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: arch.saved_at || arch.id,
      group,
      ntc_delta: ntcVal,
      delta: Math.round(dt * 100) / 100,
      wound_mean: numOrNull(arch.wound_mean),
      ref_mean: numOrNull(arch.ref_mean),
      label: `检测存档 #${arch.seq ?? arch.id}`,
      archive_id: arch.id,
      seq: arch.seq,
      semi: true,
    });
    persistLocalLabEntries();
    renderLabBoxes();
    showToast(`已将存档 #${arch.seq ?? arch.id} 记入 [${group}]`);
    return;
  }

  showToast("请先选择数据来源或开始温度采集", true);
}

export function initTrend({ sendAction, setActivePage, loadArchiveById }) {
  sendActionRef = sendAction;
  setActivePageRef = setActivePage;
  loadArchiveByIdRef = loadArchiveById || null;
  if (archivePickAllBtn) {
    archivePickAllBtn.addEventListener("click", () => setAllArchivePicks(true));
  }
  if (archivePickNoneBtn) {
    archivePickNoneBtn.addEventListener("click", () => setAllArchivePicks(false));
  }
  if (archiveSourceSelectEl) {
    archiveSourceSelectEl.addEventListener("change", () => {
      activeTrendSourceKey = archiveSourceSelectEl.value || "__archives__";
      loadArchiveTrendList();
    });
  }
  if (labSourceSelectEl) {
    labSourceSelectEl.addEventListener("change", updateLabButtonState);
  }
  if (labClearLocalBtn) {
    labClearLocalBtn.addEventListener("click", () => {
      localLabEntries = [];
      persistLocalLabEntries();
      renderLabBoxes();
      showToast("已清空本机分组统计样本");
    });
  }
  syncLabSourceOptions();
  renderLabBoxes();
}
