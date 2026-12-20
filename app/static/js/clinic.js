import { DETAIL_LABELS, fmtDelta, fmtTime, getJson, postJson, showToast, store } from "./api.js";
import { renderAssistantMessages, renderPendingDetails, setAssistantOpen, updateAssistantContext } from "./assistant.js";
import { loadArchiveTrendList, pickMeasureDelta, renderPatientTrendChart, syncTrendPatients } from "./trend.js";

const navDraftsBadgeEl = document.querySelector("#nav-drafts-badge");
const navPatientsBadgeEl = document.querySelector("#nav-patients-badge");
const importedBannerEl = document.querySelector("#imported-banner");
const importedBannerTagEl = document.querySelector("#imported-banner-tag");
const importedBannerTitleEl = document.querySelector("#imported-banner-title");
const importedBannerSubEl = document.querySelector("#imported-banner-sub");
const importedPrevBtn = document.querySelector("#imported-prev");
const importedNextBtn = document.querySelector("#imported-next");
const importedGalleryBtn = document.querySelector("#imported-gallery-btn");
const importJsonFileEl = document.querySelector("#import-json-file");
const frameImgEl = document.querySelector("#frame");
const viewHintEl = document.querySelector("#view-hint");
const archiveModalEl = document.querySelector("#archive-modal");
const archiveModalSubEl = document.querySelector("#archive-modal-sub");
const archiveGalleryListEl = document.querySelector("#archive-gallery-list");
const archiveImportAllBtn = document.querySelector("#archive-import-all-drafts");
const archiveModalCloseBtn = document.querySelector("#archive-modal-close");

const reportsListViewEl = document.querySelector("#reports-list-view");
const reportsDetailViewEl = document.querySelector("#reports-detail-view");
const clinicDraftsEl = document.querySelector("#clinic-drafts");
const draftEditTitleEl = document.querySelector("#draft-edit-title");
const draftGatePillEl = document.querySelector("#draft-gate-pill");
const draftDeleteBtn = document.querySelector("#draft-delete-btn");
const draftBackBtn = document.querySelector("#draft-back-btn");
const draftKpiTwEl = document.querySelector("#draft-kpi-tw");
const draftKpiTrEl = document.querySelector("#draft-kpi-tr");
const draftKpiDtEl = document.querySelector("#draft-kpi-dt");
const draftKpiAreaEl = document.querySelector("#draft-kpi-area");
const draftRuleCardEl = document.querySelector("#draft-rule-card");
const draftRuleTitleEl = document.querySelector("#draft-rule-title");
const draftRuleBadgeEl = document.querySelector("#draft-rule-badge");
const draftGateNoteEl = document.querySelector("#draft-gate-note");

const draftThermalImgEl = document.querySelector("#draft-thermal-img");
const draftThermalEmptyEl = document.querySelector("#draft-thermal-empty");
const draftThermalLabelEl = document.querySelector("#draft-thermal-label");
const draftThermalTabsEl = document.querySelector("#draft-thermal-tabs");
const draftTabRawEl = document.querySelector("#draft-tab-raw");
const draftTabScreenEl = document.querySelector("#draft-tab-screen");
const draftVisibleImgEl = document.querySelector("#draft-visible-img");
const draftVisibleEmptyEl = document.querySelector("#draft-visible-empty");
const draftPhotoActionsEl = document.querySelector("#draft-photo-actions");
const draftPhotoCamSelectEl = document.querySelector("#draft-photo-cam-select");
const draftPhotoGrabBtn = document.querySelector("#draft-photo-grab-btn");
const draftPhotoUploadBtn = document.querySelector("#draft-photo-upload-btn");
const draftPhotoFileEl = document.querySelector("#draft-photo-file");

const draftSiteEl = document.querySelector("#draft-site");
const draftDurationEl = document.querySelector("#draft-duration");
const draftSymptomsEl = document.querySelector("#draft-symptoms");
const draftTreatmentEl = document.querySelector("#draft-treatment");
const draftNotesEl = document.querySelector("#draft-notes");
const draftSaveDetailsBtn = document.querySelector("#draft-save-details");
const draftOpenChatBtn = document.querySelector("#draft-open-chat");
const draftSupplementsListEl = document.querySelector("#draft-supplements-list");
const draftArchiveHintEl = document.querySelector("#draft-archive-hint");
const draftTargetWrapEl = document.querySelector("#draft-target-wrap");
const draftTargetPatientEl = document.querySelector("#draft-target-patient");
const draftArchiveBtn = document.querySelector("#draft-archive");

const clinicPatientCountEl = document.querySelector("#clinic-patient-count");
const clinicPatientsEl = document.querySelector("#clinic-patients");
const patientHistoryTitleEl = document.querySelector("#patient-history-title");
const patientHistoryWrapEl = document.querySelector("#patient-history-wrap");
const patientCreateBtn = document.querySelector("#patient-create-btn");
const patientImportArchiveBtn = document.querySelector("#patient-import-archive-btn");
const patientCreateModalEl = document.querySelector("#patient-create-modal");
const patientCreateNameEl = document.querySelector("#patient-create-name");
const patientCreateNotesEl = document.querySelector("#patient-create-notes");
const patientCreateCancelBtn = document.querySelector("#patient-create-cancel");
const patientCreateConfirmBtn = document.querySelector("#patient-create-confirm");
const patientImportModalEl = document.querySelector("#patient-import-modal");
const patientImportSubEl = document.querySelector("#patient-import-sub");
const patientImportListEl = document.querySelector("#patient-import-list");
const patientImportSelectNewBtn = document.querySelector("#patient-import-select-new");
const patientImportClearBtn = document.querySelector("#patient-import-clear");
const patientImportConfirmBtn = document.querySelector("#patient-import-confirm");
const patientImportCloseBtn = document.querySelector("#patient-import-close");

let activePatientMeasurementIds = new Set();
const clinicReportsEl = document.querySelector("#clinic-reports");
const clinicEvidenceEl = document.querySelector("#clinic-evidence");

const draftModalEl = document.querySelector("#draft-modal");
const draftModalMetaEl = document.querySelector("#draft-modal-meta");
const draftModalTitleEl = document.querySelector("#draft-modal-title");
const draftModalCancelBtn = document.querySelector("#draft-modal-cancel");
const draftModalConfirmBtn = document.querySelector("#draft-modal-confirm");

let setActivePageRef = null;
let renderStateRef = null;

export function syncVisibleCameraOptions(devices) {
  if (!draftPhotoCamSelectEl) return;
  const cams = (devices || []).filter((d) => String(d.id || "").startsWith("cam:"));
  draftPhotoCamSelectEl.replaceChildren();
  if (cams.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "无可用可见光相机";
    draftPhotoCamSelectEl.appendChild(opt);
    draftPhotoGrabBtn.disabled = true;
    return;
  }
  for (const cam of cams) {
    const idx = String(cam.id).split(":")[1];
    const opt = document.createElement("option");
    opt.value = idx;
    opt.textContent = cam.label || cam.id;
    draftPhotoCamSelectEl.appendChild(opt);
  }
  // 默认优先选非热像摄像头作为可见光抓拍源
  const nonThermal = cams.find((c) => !/UVC|HIK|THERMAL/i.test(c.label || ""));
  if (nonThermal) {
    draftPhotoCamSelectEl.value = String(nonThermal.id).split(":")[1];
  }
  draftPhotoGrabBtn.disabled = Boolean(store.activeDraft && store.activeDraft.status === "archived");
}

function syncTargetPatientSelect(patients) {
  if (!draftTargetPatientEl) return;
  const previous = draftTargetPatientEl.value;
  draftTargetPatientEl.replaceChildren();
  const defOpt = document.createElement("option");
  defOpt.value = "";
  defOpt.textContent = "自动新建下一位患者";
  draftTargetPatientEl.appendChild(defOpt);
  for (const p of patients || []) {
    const opt = document.createElement("option");
    opt.value = p.patient_ref;
    opt.textContent = `追加至 ${p.display_name || p.patient_ref} (${p.patient_ref} · ${p.measurement_count || 0}次)`;
    draftTargetPatientEl.appendChild(opt);
  }
  if ([...draftTargetPatientEl.options].some((o) => o.value === previous)) {
    draftTargetPatientEl.value = previous;
  }
}

export function renderImportedBanner() {
  if (!store.importedMeasurement && !store.importedArchive) {
    importedBannerEl.hidden = true;
    return;
  }
  importedBannerEl.hidden = false;
  const arch = store.importedArchive;
  const m = (arch?.measurement || store.importedMeasurement)?.metrics || {};
  const st = arch?.state || {};
  const hasReal = Number.isFinite(Number(m.delta_t_c)) && m.delta_t_c !== null;
  const tw = hasReal ? Number(m.t_wound_mean_c) : Number(st.wound?.mean ?? m.estimated_t_wound_mean_c);
  const tr = hasReal ? Number(m.t_ref_far_c) : Number(st.ref?.mean ?? m.estimated_t_ref_far_c);
  const dt = hasReal ? Number(m.delta_t_c) : Number(st.delta ?? m.estimated_delta_t_c);
  const pfx = hasReal ? "" : "≈";
  const parts = [];
  if (Number.isFinite(tw)) parts.push(`Tw ${pfx}${tw.toFixed(2)}°C`);
  if (Number.isFinite(tr)) parts.push(`Tref ${pfx}${tr.toFixed(2)}°C`);
  if (Number.isFinite(dt)) parts.push(`ΔT ${pfx}${fmtDelta(dt)}`);

  if (arch) {
    if (importedBannerTagEl) importedBannerTagEl.textContent = "已导入检测存档";
    const total = store.archiveList.length;
    const pos = store.archiveIndex >= 0 ? ` (${store.archiveIndex + 1}/${total})` : "";
    const ruleLabel = store.importedAnalysis?.rule_result?.label || arch.grade_text || "半定量 OSD 反演";
    importedBannerTitleEl.textContent = `存档 #${arch.seq ?? "—"} · ${arch.id}${pos} · ${ruleLabel}`;
    importedBannerSubEl.textContent = parts.join(" · ") || "已加载存档图像与数据";
    if (importedPrevBtn) {
      importedPrevBtn.hidden = total <= 1;
      importedPrevBtn.disabled = store.archiveIndex <= 0;
    }
    if (importedNextBtn) {
      importedNextBtn.hidden = total <= 1;
      importedNextBtn.disabled = store.archiveIndex < 0 || store.archiveIndex >= total - 1;
    }
    if (importedGalleryBtn) {
      importedGalleryBtn.hidden = total === 0;
      importedGalleryBtn.textContent = `全部存档 (${total})`;
    }
  } else {
    if (importedBannerTagEl) importedBannerTagEl.textContent = "已导入测量 JSON";
    const ruleLabel = store.importedAnalysis?.rule_result?.label || "半定量（伪彩反演）";
    importedBannerTitleEl.textContent = `${store.importedMeasurement.measurement_id || "导入测量"} · ${ruleLabel}`;
    importedBannerSubEl.textContent = parts.join(" · ") || "—";
    if (importedPrevBtn) importedPrevBtn.hidden = true;
    if (importedNextBtn) importedNextBtn.hidden = true;
    if (importedGalleryBtn) importedGalleryBtn.hidden = true;
  }
}

export function clearImportedState() {
  const hadArchive = Boolean(store.importedArchive);
  store.importedArchive = null;
  store.importedMeasurement = null;
  store.importedAnalysis = null;
  store.archiveIndex = -1;
  store.pinnedSpot = null;
  if (hadArchive && frameImgEl) {
    frameImgEl.src = `/stream.mjpg?t=${Date.now()}`;
    syncViewHint(store.lastState?.view || "original");
  }
  if (store.lastState && renderStateRef) renderStateRef(store.lastState);
  else renderImportedBanner();
}

export function buildArchiveImageUrl(arch, viewMode = store.viewMode, weight = store.archiveWeight) {
  if (!arch) return "";
  const base = arch.raw_image_url || arch.screenshot_url || "";
  if (!base) return "";
  const safeView = ["original", "removed", "compare", "isotherm"].includes(viewMode) ? viewMode : "original";
  const safeWeight = ["thermal", "u2netp", "u2net", "human"].includes(weight) ? weight : "thermal";
  if (safeView === "original") return base;
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}view=${encodeURIComponent(safeView)}&weight=${encodeURIComponent(safeWeight)}`;
}

export function syncViewHint(mode) {
  if (!viewHintEl) return;
  if (mode === "compare") {
    viewHintEl.hidden = false;
    viewHintEl.textContent = "左：原图  |  右：去背景";
  } else if (mode === "isotherm") {
    viewHintEl.hidden = false;
    viewHintEl.textContent = "黄线 ≥ +1.0°C 关注  ·  红线 ≥ +2.2°C 告警";
  } else {
    viewHintEl.hidden = true;
  }
}

export function refreshImportedArchiveImage(bust = false) {
  if (!store.importedArchive || !frameImgEl) return;
  const base = buildArchiveImageUrl(store.importedArchive, store.viewMode, store.archiveWeight);
  if (!base) return;
  frameImgEl.src = bust && store.viewMode !== "original" ? `${base}${base.includes("?") ? "&" : "?"}t=${Date.now()}` : base;
  syncViewHint(store.viewMode);
}

export async function recomputeImportedArchive(mode, rois = null) {
  if (!store.importedArchive) return null;
  const payload = {
    id: store.importedArchive.id,
    mode,
    weight: store.archiveWeight || "thermal",
  };
  if (rois?.wound) payload.wound = rois.wound;
  if (rois?.ref) payload.ref = rois.ref;
  if (mode === "align_pose" && store.archiveAnchor) {
    payload.anchor = store.archiveAnchor;
  }
  try {
    const res = await postJson("/api/clinic/archive/recompute", payload);
    if (!res || !res.ok) {
      showToast(res?.error?.message || res?.error || "重算存档框选失败", true);
      return res;
    }
    store.importedArchive = res;
    store.importedMeasurement = res.measurement;
    store.importedAnalysis = res.analysis;
    if (res.anchor) store.archiveAnchor = res.anchor;
    if (res.state) {
      store.rois.wound = res.state.wound_roi || null;
      store.rois.ref = res.state.ref_roi || null;
    }
    if (store.viewMode === "isotherm") {
      refreshImportedArchiveImage(true);
    }
    if (renderStateRef) renderStateRef(store.lastState || {});
    else renderImportedBanner();
    return res;
  } catch (_err) {
    showToast("存档重算请求失败，请检查本机服务", true);
    return { ok: false, error: "请求失败" };
  }
}

export async function loadArchiveById(archiveId) {
  try {
    const res = await getJson(`/api/clinic/archive?id=${encodeURIComponent(archiveId)}`);
    if (!res || !res.ok) {
      showToast(res?.error?.message || res?.error || "载入检测存档失败", true);
      return false;
    }
    store.importedArchive = res;
    store.importedMeasurement = res.measurement;
    store.importedAnalysis = res.analysis;
    store.pinnedSpot = null;
    store.archiveIndex = store.archiveList.findIndex((item) => item.id === res.id);
    if (res.state) {
      store.rois.wound = res.state.wound_roi || null;
      store.rois.ref = res.state.ref_roi || null;
    }
    if (frameImgEl) {
      frameImgEl.src = buildArchiveImageUrl(res, store.viewMode, store.archiveWeight);
    }
    syncViewHint(store.viewMode);
    store.assistantMessages = [];
    renderAssistantMessages();
    if (renderStateRef) renderStateRef(store.lastState || {});
    else renderImportedBanner();
    const dtVal = res.state?.delta;
    const dtText = Number.isFinite(Number(dtVal)) ? ` · ΔT ≈${fmtDelta(dtVal)}` : "";
    showToast(`已导入存档 #${res.seq ?? "—"}（${res.id}${dtText}）`);
    return true;
  } catch (_err) {
    showToast("读取检测存档失败，请检查本机服务", true);
    return false;
  }
}

export async function loadArchiveOneClick() {
  try {
    const res = await getJson("/api/clinic/archives");
    if (!res || !res.ok) {
      showToast(res?.error?.message || res?.error || "读取检测存档目录失败", true);
      return;
    }
    store.archiveList = res.archives || [];
    store.archiveDir = res.archive_dir || "";
    if (store.archiveList.length === 0) {
      showToast(`未在检测存档目录找到记录：${store.archiveDir || "检测存档"}`, true);
      return;
    }
    await loadArchiveById(store.archiveList[0].id);
  } catch (_err) {
    showToast("读取检测存档失败，请检查本机服务", true);
  }
}

export async function stepImportedArchive(delta) {
  if (!store.archiveList.length) return;
  const cur = store.archiveIndex >= 0 ? store.archiveIndex : 0;
  const next = Math.max(0, Math.min(store.archiveList.length - 1, cur + delta));
  if (next === cur) return;
  await loadArchiveById(store.archiveList[next].id);
}

function renderArchiveGallery() {
  if (!archiveGalleryListEl) return;
  if (archiveModalSubEl) {
    archiveModalSubEl.textContent = `目录：${store.archiveDir || "检测存档"}（共 ${store.archiveList.length} 条）`;
  }
  archiveGalleryListEl.replaceChildren();
  if (!store.archiveList.length) {
    const empty = document.createElement("p");
    empty.className = "empty-note";
    empty.textContent = "未找到检测存档记录";
    archiveGalleryListEl.appendChild(empty);
    return;
  }
  for (const item of store.archiveList) {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `archive-card ${store.importedArchive?.id === item.id ? "is-active" : ""}`;

    const img = document.createElement("img");
    img.className = "archive-thumb";
    img.loading = "lazy";
    img.alt = `存档 ${item.id}`;
    img.src = item.screenshot_url || item.raw_image_url || "";

    const body = document.createElement("div");
    body.className = "archive-card-body";
    const top = document.createElement("div");
    top.className = "archive-card-top";
    const title = document.createElement("strong");
    title.textContent = `#${item.seq} · ${String(item.saved_at || item.id).replace("T", " ").slice(5, 16)}`;
    const dtTag = document.createElement("span");
    dtTag.className = `chip-tag ${Number(item.delta) >= 2.2 ? "is-orange" : "is-teal"}`;
    dtTag.textContent = Number.isFinite(Number(item.delta)) ? `ΔT ≈${fmtDelta(item.delta)}` : "ΔT —";
    top.append(title, dtTag);

    const meta1 = document.createElement("div");
    meta1.className = "archive-card-meta";
    const tw = Number.isFinite(Number(item.wound_mean)) ? `${Number(item.wound_mean).toFixed(1)}°C` : "—";
    const tr = Number.isFinite(Number(item.ref_mean)) ? `${Number(item.ref_mean).toFixed(1)}°C` : "—";
    meta1.textContent = `Tw ≈${tw} · Tref ≈${tr}`;

    const meta2 = document.createElement("div");
    meta2.className = "archive-card-meta";
    meta2.textContent = item.pattern || item.est_grade_text || item.grade_text || item.id;

    body.append(top, meta1, meta2);
    card.append(img, body);
    card.addEventListener("click", async () => {
      const ok = await loadArchiveById(item.id);
      if (ok && archiveModalEl) archiveModalEl.hidden = true;
    });
    archiveGalleryListEl.appendChild(card);
  }
}

export async function openArchiveGallery() {
  try {
    const res = await getJson("/api/clinic/archives");
    if (res && res.ok) {
      store.archiveList = res.archives || [];
      store.archiveDir = res.archive_dir || "";
    }
  } catch (_err) {
    // 使用缓存列表
  }
  renderArchiveGallery();
  if (archiveModalEl) archiveModalEl.hidden = false;
}

async function importAllArchivesAsDrafts() {
  if (!archiveImportAllBtn) return;
  archiveImportAllBtn.disabled = true;
  const oldLabel = archiveImportAllBtn.textContent;
  archiveImportAllBtn.textContent = "导入中...";
  try {
    const res = await postJson("/api/clinic/archives/import_drafts", {});
    if (!res || !res.ok) {
      showToast(res?.error?.message || res?.error || "批量导入草稿失败", true);
      return;
    }
    const msg = `已批量导入 ${res.created} 条存档草稿（跳过已存在 ${res.skipped} 条）`;
    showToast(msg, Boolean(res.errors && res.errors.length));
    await loadClinic(false);
  } catch (_err) {
    showToast("批量导入草稿请求失败", true);
  } finally {
    archiveImportAllBtn.disabled = false;
    archiveImportAllBtn.textContent = oldLabel;
  }
}

export async function loadExampleMeasurement() {
  try {
    const res = await getJson("/api/clinic/example");
    if (!res || !res.ok) {
      showToast(res?.error?.message || res?.error || "载入示例测量失败", true);
      return;
    }
    const hadArchive = Boolean(store.importedArchive);
    store.importedArchive = null;
    store.archiveIndex = -1;
    if (hadArchive && frameImgEl) frameImgEl.src = `/stream.mjpg?t=${Date.now()}`;
    store.importedMeasurement = res.measurement;
    store.importedAnalysis = res.analysis;
    store.assistantMessages = [];
    renderAssistantMessages();
    if (store.lastState && renderStateRef) renderStateRef(store.lastState);
    else renderImportedBanner();
    showToast("已载入示例测量 JSON（MEAS-DEMO-0001），可体验保存草稿、循证对话与归档");
  } catch (_err) {
    showToast("载入示例 JSON 失败", true);
  }
}

export async function handleImportJsonFile(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const analysis = await postJson("/api/clinic/analyze", { measurement: parsed });
    const hadArchive = Boolean(store.importedArchive);
    store.importedArchive = null;
    store.archiveIndex = -1;
    if (hadArchive && frameImgEl) frameImgEl.src = `/stream.mjpg?t=${Date.now()}`;
    store.importedMeasurement = parsed;
    store.importedAnalysis = analysis;
    store.assistantMessages = [];
    renderAssistantMessages();
    if (store.lastState && renderStateRef) renderStateRef(store.lastState);
    else renderImportedBanner();
    showToast(`已导入 ${file.name}（${analysis?.rule_result?.label || "半定量（伪彩反演）"}）`);
  } catch (_err) {
    showToast("导入失败：请确认文件是有效的测量 JSON", true);
  } finally {
    if (importJsonFileEl) importJsonFileEl.value = "";
  }
}

export function renderEvidenceList(items) {
  clinicEvidenceEl.replaceChildren();
  for (const ev of items || []) {
    const card = document.createElement("article");
    card.className = `evidence-card ${ev.evidence_id === store.focusEvidenceId ? "is-focus" : ""}`;
    const top = document.createElement("div");
    top.className = "list-card-tags";
    const idTag = document.createElement("span");
    idTag.className = "chip-tag is-teal";
    idTag.textContent = ev.evidence_id;
    const typeTag = document.createElement("span");
    typeTag.className = "chip-tag";
    typeTag.textContent = `${ev.type || ""} · ${ev.year || ""}`;
    top.append(idTag, typeTag);

    const h3 = document.createElement("h3");
    h3.textContent = ev.title || "";
    const p = document.createElement("p");
    p.textContent = ev.verified_excerpt || "";
    const pop = document.createElement("small");
    pop.textContent = `适用边界：${ev.population || "按原研究条件"}`;
    const link = document.createElement("a");
    link.href = ev.source_url || "#";
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = "查看原始文献来源 ↗";

    card.append(top, h3, p, pop, link);
    clinicEvidenceEl.appendChild(card);
  }
}

export function jumpToEvidence(evId) {
  store.focusEvidenceId = evId || "";
  if (setActivePageRef) setActivePageRef("evidence");
  renderEvidenceList((store.clinicData && store.clinicData.evidence) || []);
}

export function renderDraftDetail(draft) {
  store.activeDraft = draft;
  if (!draft) {
    reportsDetailViewEl.hidden = true;
    reportsListViewEl.hidden = false;
    updateAssistantContext();
    return;
  }
  reportsListViewEl.hidden = true;
  reportsDetailViewEl.hidden = false;

  const archived = draft.status === "archived";
  const passed = draft.quality_gate === "passed";
  const m = draft.measurement?.metrics || {};
  const rule = draft.rule_result;

  draftEditTitleEl.value = draft.title || "";
  draftEditTitleEl.disabled = archived;
  draftDeleteBtn.hidden = archived;
  draftDeleteBtn.disabled = archived;

  draftGatePillEl.className = "gate-pill";
  if (archived) {
    draftGatePillEl.classList.add("is-arch");
    draftGatePillEl.textContent = `已归档 · ${draft.patient_name || draft.patient_ref || ""}`;
  } else if (passed) {
    draftGatePillEl.classList.add("is-pass");
    draftGatePillEl.textContent = "草稿 · 实测有效";
  } else {
    draftGatePillEl.classList.add("is-est");
    draftGatePillEl.textContent = "草稿 · 半定量";
  }

  draftKpiTwEl.textContent = Number.isFinite(Number(m.t_wound_mean_c)) ? `${Number(m.t_wound_mean_c).toFixed(2)} °C` : "—";
  draftKpiTrEl.textContent = Number.isFinite(Number(m.t_ref_far_c)) ? `${Number(m.t_ref_far_c).toFixed(2)} °C` : "—";
  draftKpiDtEl.textContent = Number.isFinite(Number(m.delta_t_c))
    ? fmtDelta(m.delta_t_c)
    : Number.isFinite(Number(m.estimated_delta_t_c))
    ? `≈${fmtDelta(m.estimated_delta_t_c)}`
    : "—";
  draftKpiAreaEl.textContent = Number.isFinite(Number(m.area_ratio)) ? `${(Number(m.area_ratio) * 100).toFixed(1)} %` : "—";

  draftRuleCardEl.classList.toggle("is-normal", rule?.level === "normal");
  if (rule) {
    draftRuleTitleEl.textContent = `${rule.label}  ·  ΔT ${fmtDelta(rule.delta_t_c)}`;
    draftRuleBadgeEl.textContent = "非确诊 · 规则独占";
    draftGateNoteEl.textContent = `规则版本 ${rule.threshold_version || "wound-delta-v1"}；单次热像不构成感染确诊，须结合创面外观并同条件复测。`;
  } else {
    const estDt = Number(m.estimated_delta_t_c);
    draftRuleTitleEl.textContent = Number.isFinite(estDt)
      ? `伪彩 OSD 反演（半定量）  ·  ≈ΔT ${fmtDelta(estDt)}`
      : "伪彩 OSD 反演（半定量）";
    draftRuleBadgeEl.textContent = "非确诊 · 趋势参考";
    draftGateNoteEl.textContent = "当前为伪彩反演估算数据，仅供趋势复盘；正式归档与 HTML 报告需使用真实温度矩阵采集。";
  }

  // 原始红外图 / 画面截图 与 可见光照片预览
  const fImg = draft.measurement?.frame_image;
  const rawUrl = draft.raw_image_url || "";
  const screenUrl = draft.screenshot_url || "";
  const applyThermalSrc = (mode) => {
    const useRaw = mode === "raw" && Boolean(rawUrl);
    const url = useRaw ? rawUrl : screenUrl;
    draftThermalImgEl.src = url;
    draftThermalImgEl.alt = useRaw ? "原始红外图" : "画面截图";
    if (draftThermalLabelEl) draftThermalLabelEl.textContent = useRaw ? "原始红外图" : "画面截图";
    if (draftTabRawEl) draftTabRawEl.classList.toggle("is-active", useRaw);
    if (draftTabScreenEl) draftTabScreenEl.classList.toggle("is-active", !useRaw);
    draftThermalImgEl.hidden = false;
    draftThermalEmptyEl.hidden = true;
  };
  if (rawUrl || screenUrl) {
    if (draftThermalTabsEl) draftThermalTabsEl.hidden = !(rawUrl && screenUrl);
    if (draftTabRawEl) draftTabRawEl.onclick = () => applyThermalSrc("raw");
    if (draftTabScreenEl) draftTabScreenEl.onclick = () => applyThermalSrc("screen");
    applyThermalSrc(rawUrl ? "raw" : "screen");
  } else if (fImg && fImg.base64) {
    if (draftThermalTabsEl) draftThermalTabsEl.hidden = true;
    if (draftThermalLabelEl) draftThermalLabelEl.textContent = "原始红外图";
    draftThermalImgEl.src = `data:${fImg.mime || "image/jpeg"};base64,${fImg.base64}`;
    draftThermalImgEl.alt = "原始红外图";
    draftThermalImgEl.hidden = false;
    draftThermalEmptyEl.hidden = true;
  } else {
    if (draftThermalTabsEl) draftThermalTabsEl.hidden = true;
    if (draftThermalLabelEl) draftThermalLabelEl.textContent = "原始红外图";
    draftThermalImgEl.hidden = true;
    draftThermalImgEl.removeAttribute("src");
    draftThermalEmptyEl.hidden = false;
  }

  const vImg = draft.measurement?.visible_image;
  if (vImg && vImg.base64) {
    draftVisibleImgEl.src = `data:${vImg.mime || "image/jpeg"};base64,${vImg.base64}`;
    draftVisibleImgEl.hidden = false;
    draftVisibleEmptyEl.hidden = true;
  } else {
    draftVisibleImgEl.hidden = true;
    draftVisibleImgEl.removeAttribute("src");
    draftVisibleEmptyEl.hidden = false;
  }
  draftPhotoActionsEl.hidden = archived;
  draftPhotoUploadBtn.disabled = archived;
  draftPhotoGrabBtn.disabled = archived || !draftPhotoCamSelectEl.value;

  const d = draft.details || {};
  draftSiteEl.value = d.site || "";
  draftDurationEl.value = d.duration || "";
  draftSymptomsEl.value = d.symptoms || "";
  draftTreatmentEl.value = d.treatment || "";
  draftNotesEl.value = d.notes || "";
  for (const el of [draftSiteEl, draftDurationEl, draftSymptomsEl, draftTreatmentEl, draftNotesEl]) {
    el.disabled = archived;
  }
  draftSaveDetailsBtn.disabled = archived;

  syncTargetPatientSelect((store.clinicData && store.clinicData.patients) || []);
  draftTargetWrapEl.hidden = archived;
  draftTargetPatientEl.disabled = archived || !passed;
  draftArchiveBtn.disabled = archived ? false : !passed;
  draftArchiveBtn.textContent = archived ? "查看患者档案" : "保存为患者档案";
  draftArchiveHintEl.textContent = archived
    ? `已归档为 ${draft.patient_name || ""}（${draft.patient_ref || ""}），当前草稿只读锁定。`
    : "存入患者档案时支持新建（患者01、患者02…）或追加至已有患者用于纵向随访，生成带 SHA-256 哈希的可打印 HTML 报告；仅实测温度矩阵记录支持正式归档。";

  draftSupplementsListEl.replaceChildren();
  const sups = draft.supplements || [];
  if (sups.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-note";
    empty.textContent = "暂无补充记录。点击“打开循证对话”口述创口情况即可自动提取并确认写入。";
    draftSupplementsListEl.appendChild(empty);
  } else {
    for (const item of [...sups].reverse()) {
      const row = document.createElement("div");
      row.className = "list-card-btn";
      const main = document.createElement("div");
      main.className = "list-card-main";
      const title = document.createElement("strong");
      title.textContent = item.text;
      const sub = document.createElement("small");
      const fNames = (item.fields || []).map((k) => DETAIL_LABELS[k] || k).join("、");
      sub.textContent = `${fmtTime(item.at)}${fNames ? ` · 写入：${fNames}` : ""}`;
      main.append(title, sub);
      const tag = document.createElement("span");
      tag.className = "chip-tag";
      tag.textContent = item.source === "chat" ? "对话提取" : "手动";
      row.append(main, tag);
      draftSupplementsListEl.appendChild(row);
    }
  }

  store.assistantMessages = (draft.chat || []).map((mItem, idx) => ({
    id: `draft-${draft.draft_id}-${idx}`,
    role: mItem.role,
    text: mItem.text,
    meta: null,
  }));
  store.pendingDetails = null;
  renderAssistantMessages();
  renderPendingDetails();
  updateAssistantContext();
}

export async function openDraftById(draftId) {
  try {
    const res = await getJson(`/api/clinic/draft?draft_id=${encodeURIComponent(draftId)}`);
    if (!res || !res.ok || !res.draft) {
      showToast(res?.error?.message || res?.error || "打开草稿失败", true);
      return;
    }
    renderDraftDetail(res.draft);
  } catch (_err) {
    showToast("读取草稿详情失败", true);
  }
}

async function deleteDraftWithConfirm(draftId, title) {
  if (!draftId) return;
  const ok = window.confirm(`确认删除未归档草稿「${title || draftId}」？此操作不可撤销。`);
  if (!ok) return;
  const res = await postJson("/api/clinic/draft/delete", { draft_id: draftId });
  if (res && res.ok) {
    showToast("已删除草稿");
    if (store.activeDraft && store.activeDraft.draft_id === draftId) {
      renderDraftDetail(null);
    }
    await loadClinic(false);
  } else {
    showToast(res?.error?.message || res?.error || "删除草稿失败", true);
  }
}

async function uploadVisiblePhotoFile(file) {
  if (!file || !store.activeDraft || store.activeDraft.status === "archived") return;
  try {
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(file);
    });
    const res = await postJson("/api/clinic/draft/photo", {
      draft_id: store.activeDraft.draft_id,
      image_base64: dataUrl,
    });
    if (res && res.ok && res.draft) {
      showToast("已附加可见光创面照片（将随报告存档）");
      renderDraftDetail(res.draft);
      await loadClinic(false);
    } else {
      showToast(res?.error?.message || res?.error || "上传可见光照片失败", true);
    }
  } catch (_err) {
    showToast("上传图片失败", true);
  } finally {
    draftPhotoFileEl.value = "";
  }
}

async function grabVisiblePhotoFromCamera() {
  if (!store.activeDraft || store.activeDraft.status === "archived") return;
  const idx = draftPhotoCamSelectEl.value;
  if (idx === "") {
    showToast("未检测到可用可见光摄像头", true);
    return;
  }
  draftPhotoGrabBtn.disabled = true;
  try {
    const res = await postJson("/api/clinic/draft/photo", {
      draft_id: store.activeDraft.draft_id,
      camera_index: Number(idx),
    });
    if (res && res.ok && res.draft) {
      showToast("已抓拍可见光创面照片并写入草稿");
      renderDraftDetail(res.draft);
      await loadClinic(false);
    } else {
      showToast(res?.error?.message || res?.error || "可见光抓拍失败", true);
    }
  } finally {
    draftPhotoGrabBtn.disabled = Boolean(store.activeDraft && store.activeDraft.status === "archived");
  }
}

export async function selectPatient(patientRef) {
  store.activePatientRef = patientRef;
  const patients = (store.clinicData && store.clinicData.patients) || [];
  renderPatientList(patients);
  const matched = patients.find((p) => p.patient_ref === patientRef);
  const label = matched ? `${matched.display_name || matched.patient_ref} (${matched.patient_ref})` : patientRef;
  patientHistoryTitleEl.textContent = `检测记录 · ${label}`;
  try {
    const res = await getJson(`/api/clinic/patient/history?patient_ref=${encodeURIComponent(patientRef)}`);
    if (!res || !res.ok) return;
    const rows = res.measurements || [];
    activePatientMeasurementIds = new Set(rows.map((r) => String(r.measurement_id || "")));
    renderPatientTrendChart(label, rows);

    patientHistoryWrapEl.replaceChildren();
    if (rows.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-note";
      empty.textContent = "该档案暂无测量记录，可点击右上角“导入存档”追加检测存档。";
      patientHistoryWrapEl.appendChild(empty);
    } else {
      const tbl = document.createElement("table");
      tbl.className = "data-table";
      const thead = document.createElement("thead");
      const hr = document.createElement("tr");
      for (const colLabel of ["测量编号", "采集时间", "ΔT", "本地等级", "状态"]) {
        const th = document.createElement("th");
        th.textContent = colLabel;
        hr.appendChild(th);
      }
      thead.appendChild(hr);
      const tbody = document.createElement("tbody");
      for (const item of rows) {
        const tr = document.createElement("tr");
        const dtInfo = pickMeasureDelta(item.metrics);
        const dtText = dtInfo.value === null ? "—" : `${dtInfo.approx ? "≈" : ""}${fmtDelta(dtInfo.value)}`;
        const lv = item.rule_result?.level || (dtInfo.approx ? "semi" : "");
        const levelLabel = item.rule_result?.label || (dtInfo.approx ? "半定量（伪彩反演）" : "—");
        const cells = [item.measurement_id, fmtTime(item.captured_at), dtText, levelLabel, "已归档"];
        cells.forEach((txt, idx) => {
          const td = document.createElement("td");
          if (idx === 4) {
            const wrap = document.createElement("div");
            wrap.className = "table-status-wrap";
            const pill = document.createElement("span");
            pill.className = `gate-pill ${lv === "normal" ? "is-pass" : lv === "semi" ? "is-arch" : "is-warn"}`;
            pill.textContent = dtInfo.approx ? "半定量" : txt;
            wrap.appendChild(pill);
            if (item.archive_id) {
              const replayBtn = document.createElement("button");
              replayBtn.type = "button";
              replayBtn.className = "mini-btn";
              replayBtn.textContent = "复盘";
              replayBtn.title = "回载该存档热像到实时筛查视口";
              replayBtn.addEventListener("click", async () => {
                const ok = await loadArchiveById(item.archive_id);
                if (ok && setActivePageRef) setActivePageRef("screen");
              });
              wrap.appendChild(replayBtn);
            }
            td.appendChild(wrap);
          } else {
            td.textContent = txt;
          }
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      }
      tbl.append(thead, tbody);
      patientHistoryWrapEl.appendChild(tbl);
    }

    renderReportList(res.reports || []);
  } catch (_err) {
    // 忽略
  }
}

function renderPatientList(patients) {
  clinicPatientsEl.replaceChildren();
  if (!patients.length) {
    const empty = document.createElement("p");
    empty.className = "empty-note";
    empty.textContent = "暂无患者档案。在报告中心归档任意实测温度草稿即可自动建档（患者01）。";
    clinicPatientsEl.appendChild(empty);
    patientHistoryWrapEl.replaceChildren();
    renderPatientTrendChart("", []);
    return;
  }
  for (const p of patients) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `list-card-btn ${p.patient_ref === store.activePatientRef ? "is-active" : ""}`;
    const main = document.createElement("div");
    main.className = "list-card-main";
    const t = document.createElement("strong");
    t.textContent = `${p.display_name || p.patient_ref}`;
    const s = document.createElement("small");
    s.textContent = `${p.patient_ref} · 建档 ${fmtTime(p.created_at)}`;
    main.append(t, s);
    const pill = document.createElement("span");
    pill.className = "gate-pill is-arch";
    pill.textContent = `${p.measurement_count || 0} 次`;
    btn.append(main, pill);
    btn.addEventListener("click", () => selectPatient(p.patient_ref));
    clinicPatientsEl.appendChild(btn);
  }
}

function renderReportList(reports) {
  clinicReportsEl.replaceChildren();
  if (!reports.length) {
    const empty = document.createElement("p");
    empty.className = "empty-note";
    empty.textContent = "暂无可追溯 HTML 报告";
    clinicReportsEl.appendChild(empty);
    return;
  }
  for (const r of reports) {
    const link = document.createElement("a");
    link.className = "list-card-btn";
    link.href = `/api/clinic/report/${encodeURIComponent(r.report_id)}`;
    link.target = "_blank";
    link.rel = "noreferrer";
    const main = document.createElement("div");
    main.className = "list-card-main";
    const t = document.createElement("strong");
    t.textContent = r.report_id;
    const s = document.createElement("small");
    s.textContent = `${r.patient_ref} · ${r.measurement_id} · ${fmtTime(r.created_at)}`;
    main.append(t, s);
    const pill = document.createElement("span");
    pill.className = "gate-pill is-pass";
    pill.textContent = "打开 / 打印报告 ↗";
    link.append(main, pill);
    clinicReportsEl.appendChild(link);
  }
}

export async function loadClinic(notify = false) {
  try {
    const data = await getJson("/api/clinic/summary");
    if (!data || !data.ok) return;
    store.clinicData = data;
    const drafts = data.drafts || [];
    const patients = data.patients || [];
    const reports = data.reports || [];

    navDraftsBadgeEl.textContent = String(drafts.length);
    navPatientsBadgeEl.textContent = String(patients.length);
    clinicPatientCountEl.textContent = `${patients.length} 位患者`;
    syncTargetPatientSelect(patients);
    syncTrendPatients(patients);

    clinicDraftsEl.replaceChildren();
    if (drafts.length === 0) {
      const empty = document.createElement("p");
      empty.className = "empty-note";
      empty.textContent = "报告中心暂无草稿。请在“实时筛查”采集温度帧或点击“示例 JSON”后保存草稿。";
      clinicDraftsEl.appendChild(empty);
    } else {
      for (const item of drafts) {
        const rowWrap = document.createElement("div");
        rowWrap.className = "draft-row-wrap";

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "list-card-btn";
        const main = document.createElement("div");
        main.className = "list-card-main";
        const title = document.createElement("strong");
        title.textContent = item.title;
        const sub = document.createElement("small");
        const estD = item.rule_result ? null : Number(item.estimated_delta_t_c);
        const estText = !item.rule_result && item.estimated_delta_t_c !== null && item.estimated_delta_t_c !== undefined && Number.isFinite(estD)
          ? ` · ≈ΔT ${fmtDelta(estD)}`
          : "";
        sub.textContent = `${item.draft_id} · ${item.measurement_id || "—"} · 更新于 ${fmtTime(item.updated_at)}${estText}`;
        const tags = document.createElement("div");
        tags.className = "list-card-tags";
        if (item.rule_result) {
          const t1 = document.createElement("span");
          t1.className = `gate-pill ${item.rule_result.level === "normal" ? "is-pass" : "is-warn"}`;
          t1.textContent = `${item.rule_result.label} · ΔT ${fmtDelta(item.delta_t_c)}`;
          tags.appendChild(t1);
        } else {
          const t1 = document.createElement("span");
          t1.className = "gate-pill is-est";
          t1.textContent = "半定量（伪彩反演）";
          tags.appendChild(t1);
        }
        if (item.has_raw_image || item.has_frame_image || item.has_screenshot) {
          const tImg = document.createElement("span");
          tImg.className = "chip-tag is-teal";
          tImg.textContent = item.has_raw_image ? "含原始红外图" : "含热像图";
          tags.appendChild(tImg);
        }
        if (item.detail_count > 0) {
          const t2 = document.createElement("span");
          t2.className = "chip-tag";
          t2.textContent = `详情 ${item.detail_count} 项`;
          tags.appendChild(t2);
        }
        if (item.has_visible_image) {
          const t3 = document.createElement("span");
          t3.className = "chip-tag is-teal";
          t3.textContent = "含可见光";
          tags.appendChild(t3);
        }
        main.append(title, sub, tags);

        const right = document.createElement("span");
        right.className = `gate-pill ${item.status === "archived" ? "is-arch" : "is-warn"}`;
        right.textContent = item.status === "archived" ? `已归档 · ${item.patient_name || item.patient_ref}` : "草稿 ›";
        btn.append(main, right);
        btn.addEventListener("click", () => openDraftById(item.draft_id));
        rowWrap.appendChild(btn);

        if (item.status !== "archived") {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "btn-danger-soft draft-del-mini";
          delBtn.title = "删除该未归档草稿";
          delBtn.textContent = "删除";
          delBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            deleteDraftWithConfirm(item.draft_id, item.title);
          });
          rowWrap.appendChild(delBtn);
        }

        clinicDraftsEl.appendChild(rowWrap);
      }
    }

    renderPatientList(patients);
    if (patients.length > 0) {
      const targetRef = patients.some((p) => p.patient_ref === store.activePatientRef)
        ? store.activePatientRef
        : patients[0].patient_ref;
      if (store.activePage === "archive") {
        await selectPatient(targetRef);
      } else {
        store.activePatientRef = targetRef;
        renderReportList(reports);
      }
    } else {
      renderReportList(reports);
    }

    renderEvidenceList(data.evidence || []);
    if (notify) showToast("已刷新临床草稿与档案");
  } catch (_err) {
    if (notify) showToast("刷新临床数据失败", true);
  }
}

export function openSaveDraftModal() {
  draftModalMetaEl.replaceChildren();
  const pill = document.createElement("span");
  pill.className = "gate-pill";
  let defaultTitle = `创口筛查 ${new Date().toTimeString().slice(0, 5)}`;
  if (store.importedArchive) {
    const arch = store.importedArchive;
    const passed = store.importedAnalysis?.ok && store.importedAnalysis?.quality_gate === "passed";
    pill.classList.add(passed ? "is-pass" : "is-est");
    pill.textContent = passed ? store.importedAnalysis.rule_result.label : "半定量（伪彩反演）";
    const span = document.createElement("span");
    const dtVal = arch.state?.delta;
    span.textContent = `来源：检测存档 #${arch.seq ?? "—"} (${arch.id}) · ΔT ≈${fmtDelta(dtVal)} · 附原始红外图`;
    draftModalMetaEl.append(pill, span);
    const saved = String(arch.saved_at || arch.id).replace("T", " ").slice(0, 16);
    defaultTitle = `检测存档 #${arch.seq ?? "—"} (${saved})`;
  } else if (store.importedMeasurement) {
    const passed = store.importedAnalysis?.ok && store.importedAnalysis?.quality_gate === "passed";
    pill.classList.add(passed ? "is-pass" : "is-est");
    pill.textContent = passed ? store.importedAnalysis.rule_result.label : "半定量（伪彩反演）";
    const span = document.createElement("span");
    span.textContent = `来源：导入 JSON (${store.importedMeasurement.measurement_id}) · ΔT ${fmtDelta(store.importedMeasurement.metrics?.delta_t_c)}`;
    draftModalMetaEl.append(pill, span);
    defaultTitle = `示例创口筛查 ${new Date().toTimeString().slice(0, 5)}`;
  } else {
    const hasT = Boolean(store.lastState?.has_temperature);
    pill.classList.add(hasT && !store.lastState?.unstable ? "is-pass" : "is-est");
    pill.textContent = hasT ? "实时温度矩阵" : "伪彩预览（半定量）";
    const span = document.createElement("span");
    span.textContent = `来源：${store.lastState?.source_label || "实时画面"} · ΔT ${fmtDelta(store.lastState?.delta)}`;
    draftModalMetaEl.append(pill, span);
  }
  draftModalTitleEl.value = defaultTitle;
  draftModalEl.hidden = false;
  draftModalTitleEl.focus();
  draftModalTitleEl.select();
}

async function confirmCreateDraft() {
  const title = (draftModalTitleEl.value || "").trim() || "未命名草稿";
  draftModalConfirmBtn.disabled = true;
  try {
    const payload = store.importedArchive
      ? { title, archive_id: store.importedArchive.id, measurement: store.importedArchive.measurement }
      : store.importedMeasurement
      ? { title, measurement: store.importedMeasurement }
      : { title };
    const res = await postJson("/api/clinic/draft/create", payload);
    if (!res || !res.ok || !res.draft) {
      showToast(res?.error?.message || res?.error || "保存草稿失败", true);
      return;
    }
    draftModalEl.hidden = true;
    showToast(res.draft.quality_gate === "passed" ? "草稿已保存（实测有效）" : "草稿已保存（半定量口径）");
    await loadClinic(false);
    if (setActivePageRef) setActivePageRef("reports");
    renderDraftDetail(res.draft);
  } finally {
    draftModalConfirmBtn.disabled = false;
  }
}

async function saveDraftDetails() {
  if (!store.activeDraft || store.activeDraft.status === "archived") return;
  const res = await postJson("/api/clinic/draft/update", {
    draft_id: store.activeDraft.draft_id,
    title: draftEditTitleEl.value,
    details: {
      site: draftSiteEl.value,
      duration: draftDurationEl.value,
      symptoms: draftSymptomsEl.value,
      treatment: draftTreatmentEl.value,
      notes: draftNotesEl.value,
    },
  });
  if (res && res.ok && res.draft) {
    showToast("已更新草稿临床详情");
    renderDraftDetail(res.draft);
    await loadClinic(false);
  } else {
    showToast(res?.error?.message || res?.error || "更新失败", true);
  }
}

async function archiveCurrentDraft() {
  if (!store.activeDraft) return;
  if (store.activeDraft.status === "archived") {
    store.activePatientRef = store.activeDraft.patient_ref || "";
    if (setActivePageRef) setActivePageRef("archive");
    return;
  }
  const targetRef = (draftTargetPatientEl && draftTargetPatientEl.value) || "";
  const payload = { draft_id: store.activeDraft.draft_id };
  if (targetRef) payload.patient_ref = targetRef;
  const res = await postJson("/api/clinic/draft/archive", payload);
  if (res && res.ok && res.draft) {
    const verb = res.created_patient === false ? "已追加归档至" : "已新建并归档为";
    showToast(`${verb} ${res.display_name} (${res.patient_ref}) 并生成 HTML 报告`);
    store.activePatientRef = res.patient_ref;
    renderDraftDetail(res.draft);
    await loadClinic(false);
  } else {
    showToast(res?.error?.message || res?.error || "归档失败", true);
  }
}

async function openCreatePatientModal() {
  if (!patientCreateModalEl) return;
  const patients = (store.clinicData && store.clinicData.patients) || [];
  let maxN = 0;
  for (const p of patients) {
    if (String(p.patient_ref || "").startsWith("PT-")) {
      const n = Number(p.patient_ref.slice(3));
      if (Number.isFinite(n) && n > maxN) maxN = n;
    }
  }
  const nextLabel = `患者${String(maxN + 1).padStart(2, "0")}`;
  if (patientCreateNameEl) {
    patientCreateNameEl.value = "";
    patientCreateNameEl.placeholder = `留空自动命名为“${nextLabel}”`;
  }
  if (patientCreateNotesEl) patientCreateNotesEl.value = "";
  patientCreateModalEl.hidden = false;
  patientCreateNameEl?.focus();
}

async function confirmCreatePatient() {
  if (!patientCreateConfirmBtn) return;
  patientCreateConfirmBtn.disabled = true;
  try {
    const res = await postJson("/api/clinic/patient/create", {
      display_name: patientCreateNameEl?.value.trim() || "",
      notes: patientCreateNotesEl?.value.trim() || "",
    });
    if (!res || !res.ok || !res.patient) {
      showToast(res?.error?.message || res?.error || "新建患者失败", true);
      return;
    }
    if (patientCreateModalEl) patientCreateModalEl.hidden = true;
    store.activePatientRef = res.patient.patient_ref;
    showToast(`已新建 ${res.patient.display_name} (${res.patient.patient_ref})`);
    await loadClinic(false);
    await selectPatient(res.patient.patient_ref);
  } catch (_err) {
    showToast("新建患者失败，请检查本机服务", true);
  } finally {
    patientCreateConfirmBtn.disabled = false;
  }
}

async function openPatientImportModal() {
  if (!patientImportModalEl || !patientImportListEl) return;
  const patients = (store.clinicData && store.clinicData.patients) || [];
  if (!store.activePatientRef && patients.length > 0) {
    store.activePatientRef = patients[0].patient_ref;
  }
  if (!store.activePatientRef) {
    showToast("请先点击“新建患者”创建档案", true);
    return;
  }
  const target = patients.find((p) => p.patient_ref === store.activePatientRef);
  const label = target ? `${target.display_name || target.patient_ref} (${target.patient_ref})` : store.activePatientRef;
  if (patientImportSubEl) {
    patientImportSubEl.textContent = `目标患者：${label} · 仅追加不覆盖；伪彩存档会标注为半定量`;
  }
  patientImportModalEl.hidden = false;
  patientImportListEl.replaceChildren();
  const loading = document.createElement("p");
  loading.className = "empty-note";
  loading.textContent = "正在读取检测存档列表...";
  patientImportListEl.appendChild(loading);

  try {
    const res = await getJson("/api/clinic/archives");
    const list = res && res.ok && Array.isArray(res.archives) ? res.archives : [];
    patientImportListEl.replaceChildren();
    if (!list.length) {
      const empty = document.createElement("p");
      empty.className = "empty-note";
      empty.textContent = "未找到检测存档记录";
      patientImportListEl.appendChild(empty);
      return;
    }
    for (const item of list) {
      const already = activePatientMeasurementIds.has(String(item.measurement_id || ""));
      const card = document.createElement("label");
      card.className = `archive-pick-card ${already ? "is-imported" : ""}`;
      const topRow = document.createElement("div");
      topRow.className = "archive-pick-card-check";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = item.id;
      cb.disabled = already;
      cb.dataset.already = already ? "1" : "0";
      const tag = document.createElement("span");
      tag.className = `gate-pill ${already ? "is-arch" : "is-warn"}`;
      tag.textContent = already ? "已在档案" : item.has_temperature ? "实测" : "半定量";
      topRow.append(cb, tag);

      const thumb = document.createElement("img");
      thumb.className = "archive-thumb";
      thumb.src = item.screenshot_url || item.raw_image_url || "";
      thumb.alt = `检测存档 #${item.seq}`;
      thumb.loading = "lazy";

      const info = document.createElement("div");
      info.className = "archive-card-info";
      const top = document.createElement("div");
      top.className = "archive-card-top";
      const title = document.createElement("strong");
      title.textContent = `存档 #${item.seq}`;
      const dt = Number(item.delta);
      const dtSpan = document.createElement("span");
      dtSpan.textContent = Number.isFinite(dt) ? `${item.has_temperature ? "" : "≈"}${fmtDelta(dt)}` : "ΔT —";
      top.append(title, dtSpan);
      const meta = document.createElement("small");
      meta.className = "archive-card-meta";
      meta.textContent = String(item.saved_at || item.id).replace("T", " ").slice(0, 19);
      info.append(top, meta);

      card.append(topRow, thumb, info);
      patientImportListEl.appendChild(card);
    }
  } catch (_err) {
    patientImportListEl.replaceChildren();
    const errEl = document.createElement("p");
    errEl.className = "empty-note";
    errEl.textContent = "读取检测存档失败，请确认本机服务已启动";
    patientImportListEl.appendChild(errEl);
  }
}

async function confirmPatientImportArchives() {
  if (!patientImportListEl || !store.activePatientRef || !patientImportConfirmBtn) return;
  const ids = [...patientImportListEl.querySelectorAll('input[type="checkbox"]:checked:not(:disabled)')].map((el) => el.value);
  if (!ids.length) {
    showToast("请先勾选至少 1 条未导入的检测存档", true);
    return;
  }
  patientImportConfirmBtn.disabled = true;
  try {
    const res = await postJson("/api/clinic/patient/import_archive", {
      patient_ref: store.activePatientRef,
      archive_ids: ids,
    });
    if (!res || !res.ok) {
      showToast(res?.error?.message || res?.error || "导入存档失败", true);
      return;
    }
    if (patientImportModalEl) patientImportModalEl.hidden = true;
    showToast(`已导入 ${res.imported || 0} 条存档至 ${store.activePatientRef}${res.skipped ? `（跳过重复 ${res.skipped} 条）` : ""}`);
    await loadClinic(false);
    await selectPatient(store.activePatientRef);
    await loadArchiveTrendList();
  } catch (_err) {
    showToast("导入存档失败，请检查本机服务", true);
  } finally {
    patientImportConfirmBtn.disabled = false;
  }
}

export function initClinic({ setActivePage, renderState }) {
  setActivePageRef = setActivePage;
  renderStateRef = renderState;

  draftModalCancelBtn.addEventListener("click", () => {
    draftModalEl.hidden = true;
  });
  draftModalConfirmBtn.addEventListener("click", confirmCreateDraft);
  draftModalTitleEl.addEventListener("keydown", (event) => {
    if (event.key === "Enter") confirmCreateDraft();
  });
  draftModalEl.addEventListener("mousedown", (event) => {
    if (event.target === draftModalEl) draftModalEl.hidden = true;
  });

  draftBackBtn.addEventListener("click", () => renderDraftDetail(null));
  draftDeleteBtn.addEventListener("click", () => {
    if (store.activeDraft && store.activeDraft.status !== "archived") {
      deleteDraftWithConfirm(store.activeDraft.draft_id, store.activeDraft.title);
    }
  });
  draftSaveDetailsBtn.addEventListener("click", saveDraftDetails);
  draftArchiveBtn.addEventListener("click", archiveCurrentDraft);
  draftOpenChatBtn.addEventListener("click", () => setAssistantOpen(true));

  draftPhotoUploadBtn.addEventListener("click", () => draftPhotoFileEl.click());
  draftPhotoFileEl.addEventListener("change", (event) => uploadVisiblePhotoFile(event.target.files?.[0]));
  draftPhotoGrabBtn.addEventListener("click", grabVisiblePhotoFromCamera);

  if (archiveModalCloseBtn) {
    archiveModalCloseBtn.addEventListener("click", () => {
      if (archiveModalEl) archiveModalEl.hidden = true;
    });
  }
  if (archiveModalEl) {
    archiveModalEl.addEventListener("mousedown", (event) => {
      if (event.target === archiveModalEl) archiveModalEl.hidden = true;
    });
  }
  if (archiveImportAllBtn) {
    archiveImportAllBtn.addEventListener("click", importAllArchivesAsDrafts);
  }
  if (patientCreateBtn) {
    patientCreateBtn.addEventListener("click", openCreatePatientModal);
  }
  if (patientCreateCancelBtn) {
    patientCreateCancelBtn.addEventListener("click", () => {
      if (patientCreateModalEl) patientCreateModalEl.hidden = true;
    });
  }
  if (patientCreateConfirmBtn) {
    patientCreateConfirmBtn.addEventListener("click", confirmCreatePatient);
  }
  if (patientCreateNameEl) {
    patientCreateNameEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter") confirmCreatePatient();
    });
  }
  if (patientCreateModalEl) {
    patientCreateModalEl.addEventListener("mousedown", (event) => {
      if (event.target === patientCreateModalEl) patientCreateModalEl.hidden = true;
    });
  }
  if (patientImportArchiveBtn) {
    patientImportArchiveBtn.addEventListener("click", openPatientImportModal);
  }
  if (patientImportCloseBtn) {
    patientImportCloseBtn.addEventListener("click", () => {
      if (patientImportModalEl) patientImportModalEl.hidden = true;
    });
  }
  if (patientImportModalEl) {
    patientImportModalEl.addEventListener("mousedown", (event) => {
      if (event.target === patientImportModalEl) patientImportModalEl.hidden = true;
    });
  }
  if (patientImportSelectNewBtn) {
    patientImportSelectNewBtn.addEventListener("click", () => {
      if (!patientImportListEl) return;
      for (const cb of patientImportListEl.querySelectorAll('input[type="checkbox"]:not(:disabled)')) {
        cb.checked = true;
      }
    });
  }
  if (patientImportClearBtn) {
    patientImportClearBtn.addEventListener("click", () => {
      if (!patientImportListEl) return;
      for (const cb of patientImportListEl.querySelectorAll('input[type="checkbox"]')) {
        cb.checked = false;
      }
    });
  }
  if (patientImportConfirmBtn) {
    patientImportConfirmBtn.addEventListener("click", confirmPatientImportArchives);
  }
}
