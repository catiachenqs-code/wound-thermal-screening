import { DETAIL_LABELS, REASON_LABEL, fmtDelta, getJson, postJson, showToast, store } from "./api.js";

const assistantDrawerEl = document.querySelector("#assistant-drawer");
const assistantToggleBtn = document.querySelector("#assistant-toggle");
const assistantModeSubEl = document.querySelector("#assistant-mode-sub");
const assistantRulesBtn = document.querySelector("#assistant-rules-btn");
const assistantCfgBtn = document.querySelector("#assistant-cfg-btn");
const assistantCloseBtn = document.querySelector("#assistant-close-btn");
const assistantCtxDraftEl = document.querySelector("#assistant-ctx-draft");
const assistantCtxRuleEl = document.querySelector("#assistant-ctx-rule");
const assistantCtxDeltaEl = document.querySelector("#assistant-ctx-delta");
const assistantChatViewEl = document.querySelector("#assistant-chat-view");
const assistantRulesViewEl = document.querySelector("#assistant-rules-view");
const assistantCfgViewEl = document.querySelector("#assistant-cfg-view");
const assistantRulesBackBtn = document.querySelector("#assistant-rules-back");
const assistantCfgBackBtn = document.querySelector("#assistant-cfg-back");
const assistantRulesBodyEl = document.querySelector("#assistant-rules-body");
const assistantMessagesEl = document.querySelector("#assistant-messages");
const assistantPendingCardEl = document.querySelector("#assistant-pending-card");
const assistantPendingFieldsEl = document.querySelector("#assistant-pending-fields");
const assistantApplyPendingBtn = document.querySelector("#assistant-apply-pending");
const assistantDismissPendingBtn = document.querySelector("#assistant-dismiss-pending");
const assistantQuickEl = document.querySelector("#assistant-quick");
const assistantInputEl = document.querySelector("#assistant-input");
const assistantSendBtn = document.querySelector("#assistant-send-btn");

const llmBaseUrlEl = document.querySelector("#llm-base-url");
const llmModelEl = document.querySelector("#llm-model");
const llmApiKeyEl = document.querySelector("#llm-api-key");
const llmKeyStatusEl = document.querySelector("#llm-key-status");
const llmEnabledEl = document.querySelector("#llm-enabled");
const llmSaveBtn = document.querySelector("#llm-save-btn");
const llmClearKeyBtn = document.querySelector("#llm-clear-key-btn");

let activeAbortController = null;
let onPaintRef = null;
let onDraftUpdatedRef = null;
let onReloadClinicRef = null;

function setComposerBusy(busy) {
  store.assistantBusy = busy;
  if (busy) {
    assistantSendBtn.disabled = false;
    assistantSendBtn.textContent = "停止";
    assistantSendBtn.classList.add("btn-stop");
    assistantSendBtn.title = "点击中断当前生成";
  } else {
    assistantSendBtn.disabled = false;
    assistantSendBtn.textContent = "发送";
    assistantSendBtn.classList.remove("btn-stop");
    assistantSendBtn.title = "发送问题";
  }
}

export function setAssistantOpen(open) {
  assistantDrawerEl.hidden = !open;
  assistantToggleBtn.classList.toggle("is-on", open);
  if (open) {
    loadAssistantMeta();
    updateAssistantContext();
    setTimeout(() => assistantInputEl.focus(), 40);
  }
  if (onPaintRef) setTimeout(onPaintRef, 40);
}

export function showAssistantSubView(mode) {
  assistantChatViewEl.hidden = mode !== "chat";
  assistantRulesViewEl.hidden = mode !== "rules";
  assistantCfgViewEl.hidden = mode !== "cfg";
}

function buildSnapshotFromState(st, label = "") {
  if (!st || typeof st !== "object") return null;
  const fmt = (v, unit = "°C", nd = 2) => (typeof v === "number" && Number.isFinite(v) ? `${v.toFixed(nd)} ${unit}` : "—");
  const osd = st.osd || {};
  const phys = st.physics || {};
  const wound = st.wound || {};
  const ref = st.ref || {};
  const lines = [
    `采集状态：${st.running ? "运行中" : "已停止/存档回看"} · ${st.capture_backend || st.source_label || "—"}`,
    `来源：${st.source_label || "—"}；工作距离 ${st.distance_mm || "—"} mm；发射率 ${st.emissivity || "—"}`,
    `判定口径：${st.grade_text || "—"}`,
    `创口区均温 Tw：${fmt(wound.mean)}（峰值 ${fmt(wound.max)}）`,
    `对照皮肤 Tref：${fmt(ref.mean)}`,
    `相对温差 ΔT：${fmt(st.delta)}（峰值 ${fmt(st.delta_max)}）；OSD 反演 ΔT ${fmt(osd.est_delta)}`,
    `OSD 锚点：Max ${fmt(osd.osd_max)} / Cal ${fmt(osd.osd_cal)}；全图最高温 ${fmt(st.frame_max)}`,
    `反演分级：${osd.est_grade_text || "—"}`,
  ];
  if (phys && (phys.pattern || phys.hot_area_mm2 != null)) {
    lines.push(
      `空间热扩散：形态 ${phys.pattern || "—"}；半高热斑面积 ${fmt(phys.hot_area_mm2, "mm²", 1)}；等效直径 ${fmt(phys.equiv_diam_mm, "mm", 1)}；径向衰减斜率 ${fmt(phys.decay_slope, "°C/mm", 3)}；热晕扩散比 ${fmt(phys.halo_ratio, "×", 2)}；形态长宽比 ${fmt(phys.elongation, "", 2)}`
    );
    if (Array.isArray(phys.radial_profile) && phys.radial_profile.length) {
      lines.push(
        "径向温差剖面：" + phys.radial_profile.slice(0, 6).filter((p) => p && typeof p.delta === "number").map((p) => `r=${p.r_mm}mm Δ${p.delta >= 0 ? "+" : ""}${p.delta.toFixed(2)}°C`).join("；")
      );
    }
  }
  lines.push(`分割：${st.weight_label || "—"} · 占比 ${fmt((st.mask_fraction || 0) * 100, "%", 0)}`);
  return {
    label: label || (st.running ? "实时画面数据" : "定格画面数据"),
    grade_text: st.grade_text || "",
    wound_mean: wound.mean ?? null,
    wound_max: wound.max ?? null,
    ref_mean: ref.mean ?? null,
    delta: st.delta ?? null,
    delta_max: st.delta_max ?? null,
    est_delta: osd.est_delta ?? null,
    osd_cal: osd.osd_cal ?? null,
    osd_max: osd.osd_max ?? null,
    frame_max: st.frame_max ?? null,
    panel_text: lines.map((l) => "  " + l).join("\n"),
  };
}

export function updateAssistantContext() {
  const inDraft = store.activePage === "reports" && Boolean(store.activeDraft);
  if (inDraft) {
    assistantCtxDraftEl.hidden = false;
    assistantCtxDraftEl.textContent = `草稿：${store.activeDraft.title}`;
    assistantCtxRuleEl.className = "gate-pill";
    if (store.activeDraft.rule_result) {
      assistantCtxRuleEl.classList.add(store.activeDraft.rule_result.level === "normal" ? "is-pass" : "is-warn");
      assistantCtxRuleEl.textContent = store.activeDraft.rule_result.label;
    } else {
      assistantCtxRuleEl.classList.add("is-est");
      assistantCtxRuleEl.textContent = "半定量";
    }
    assistantCtxDeltaEl.textContent = `ΔT ${fmtDelta(store.activeDraft.delta_t_c ?? store.activeDraft.estimated_delta_t_c)}`;
  } else if (store.importedArchive) {
    const arch = store.importedArchive;
    const st = arch.state || {};
    const dt = st.delta ?? arch.measurement?.metrics?.delta_t_c ?? arch.measurement?.metrics?.estimated_delta_t_c;
    const hasReal = Boolean(st.has_temperature) || (arch.measurement?.metrics?.delta_t_c !== null && arch.measurement?.metrics?.delta_t_c !== undefined);
    assistantCtxDraftEl.hidden = false;
    assistantCtxDraftEl.textContent = `存档 #${arch.seq ?? "—"}`;
    assistantCtxRuleEl.className = `gate-pill ${hasReal ? "is-pass" : "is-est"}`;
    assistantCtxRuleEl.textContent = hasReal ? (store.importedAnalysis?.rule_result?.label || "实测温度") : "半定量";
    assistantCtxDeltaEl.textContent = dt !== null && dt !== undefined ? `ΔT ${hasReal ? "" : "≈"}${fmtDelta(dt)}` : "ΔT —";
  } else if (store.importedMeasurement) {
    assistantCtxDraftEl.hidden = true;
    assistantCtxRuleEl.className = `gate-pill ${store.importedAnalysis?.ok ? "is-warn" : "is-est"}`;
    assistantCtxRuleEl.textContent = store.importedAnalysis?.rule_result?.label || "半定量";
    const m = store.importedMeasurement.metrics || {};
    const dt = Number.isFinite(Number(m.delta_t_c)) && m.delta_t_c !== null ? m.delta_t_c : m.estimated_delta_t_c;
    const pfx = Number.isFinite(Number(m.delta_t_c)) && m.delta_t_c !== null ? "" : "≈";
    assistantCtxDeltaEl.textContent = dt !== null && dt !== undefined ? `ΔT ${pfx}${fmtDelta(dt)}` : "ΔT —";
  } else {
    assistantCtxDraftEl.hidden = true;
    const st = store.lastState || {};
    const hasT = Boolean(st.has_temperature);
    const hasEst = !hasT && (st.delta !== null && st.delta !== undefined || st.osd);
    assistantCtxRuleEl.className = `gate-pill ${hasT ? "is-pass" : "is-est"}`;
    assistantCtxRuleEl.textContent = hasT ? "实时温度矩阵" : hasEst ? "半定量 · 实时" : "待机";
    assistantCtxDeltaEl.textContent = st.delta !== null && st.delta !== undefined
      ? `ΔT ${hasT ? "" : "≈"}${fmtDelta(st.delta)}`
      : "ΔT —";
  }

  const usingModel = Boolean(store.assistantConfig?.enabled && store.assistantConfig?.has_api_key);
  const modeBase = usingModel ? `模型增强 (${store.assistantConfig.model})` : "离线规则引擎";
  assistantModeSubEl.textContent = inDraft
    ? `${modeBase} · ${store.activeDraft.status === "archived" ? "草稿只读" : "可提取草稿详情"}`
    : `${modeBase} · 只解释不确诊`;
}

export function renderAssistantMessages() {
  assistantMessagesEl.replaceChildren();
  if (store.assistantMessages.length === 0) {
    const box = document.createElement("div");
    box.className = "chat-welcome";
    const inDraft = store.activePage === "reports" && Boolean(store.activeDraft);
    box.textContent = inDraft
      ? store.activeDraft.status === "archived"
        ? "这份草稿已归档（只读），可继续围绕当前 ΔT 询问复测、证据与就医指征。"
        : "草稿模式：你可以直接描述创口情况（例如“右手背外伤4天，边缘轻度红肿，正在用碘伏换药”），助手会自动提取结构化字段供你一键写入草稿。"
      : "围绕当前测量数值提问：例如解读 ΔT、是否需要复测、证据与局限或何时就医。风险等级由本地规则独占，回答不构成确诊。";
    assistantMessagesEl.appendChild(box);
    return;
  }

  for (const msg of store.assistantMessages) {
    const wrap = document.createElement("div");
    wrap.className = `chat-bubble-wrap ${msg.role === "user" ? "is-user" : ""}`;
    const role = document.createElement("span");
    role.className = "chat-role";
    role.textContent = msg.role === "user" ? "你" : "医师助手";
    const bubble = document.createElement("div");
    bubble.className = "chat-bubble";
    bubble.textContent = msg.text;
    wrap.append(role, bubble);

    if (msg.role === "assistant" && msg.meta) {
      const metaRow = document.createElement("div");
      metaRow.className = "chat-meta";
      if (msg.meta.rule && msg.meta.rule.level !== "blocked") {
        const rBadge = document.createElement("span");
        rBadge.className = `gate-pill ${msg.meta.rule.level === "normal" ? "is-pass" : "is-warn"}`;
        rBadge.textContent = `本地规则：${msg.meta.rule.label}`;
        metaRow.appendChild(rBadge);
      }
      const sBadge = document.createElement("span");
      sBadge.className = "chip-tag";
      sBadge.textContent = msg.meta.modelUsed ? `模型 · ${msg.meta.model}` : REASON_LABEL[msg.meta.reason] || "本地规则模板";
      metaRow.appendChild(sBadge);
      wrap.appendChild(metaRow);

      if (msg.meta.violations && msg.meta.violations.length > 0) {
        const vBox = document.createElement("div");
        vBox.className = "chat-violation";
        vBox.textContent = `已拦截模型违规表述并回退本地规则：${msg.meta.violations.map((v) => v.message).join("；")}`;
        wrap.appendChild(vBox);
      }
    }

    if (msg.retryQuestion) {
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "mini-btn btn-teal-soft chat-retry-btn";
      retryBtn.textContent = "重试上次问题";
      retryBtn.addEventListener("click", () => {
        if (!store.assistantBusy) {
          sendAssistantQuestion(msg.retryQuestion, true);
        }
      });
      wrap.appendChild(retryBtn);
    }

    assistantMessagesEl.appendChild(wrap);
  }
  assistantMessagesEl.scrollTop = assistantMessagesEl.scrollHeight;
}

export function renderPendingDetails() {
  const fields = store.pendingDetails?.fields || {};
  const entries = Object.entries(fields);
  if (entries.length === 0 || !store.activeDraft || store.activeDraft.status === "archived") {
    assistantPendingCardEl.hidden = true;
    return;
  }
  assistantPendingCardEl.hidden = false;
  assistantPendingFieldsEl.replaceChildren();
  for (const [k, v] of entries) {
    const div = document.createElement("div");
    div.textContent = `${DETAIL_LABELS[k] || k}：${v}`;
    assistantPendingFieldsEl.appendChild(div);
  }
}

export async function loadAssistantMeta() {
  try {
    const res = await getJson("/api/assistant/rules");
    if (!res || !res.ok) return;
    store.assistantRules = res.rules;
    store.assistantConfig = res.config;

    assistantQuickEl.replaceChildren();
    for (const q of store.assistantRules.quick_prompts || []) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quick-chip";
      btn.textContent = q;
      btn.addEventListener("click", () => sendAssistantQuestion(q));
      assistantQuickEl.appendChild(btn);
    }

    assistantRulesBodyEl.replaceChildren();
    for (const sec of store.assistantRules.sections || []) {
      const box = document.createElement("div");
      box.className = "rule-sec";
      const h4 = document.createElement("h4");
      h4.textContent = sec.title || "";
      const ul = document.createElement("ul");
      for (const item of sec.items || []) {
        const li = document.createElement("li");
        li.textContent = item;
        ul.appendChild(li);
      }
      box.append(h4, ul);
      assistantRulesBodyEl.appendChild(box);
    }

    llmBaseUrlEl.value = store.assistantConfig.base_url || "https://api.deepseek.com/v1";
    llmModelEl.value = store.assistantConfig.model || "deepseek-chat";
    llmEnabledEl.checked = Boolean(store.assistantConfig.enabled || !store.assistantConfig.has_api_key);
    llmKeyStatusEl.textContent = store.assistantConfig.has_api_key
      ? `已配置 (${store.assistantConfig.api_key_preview})`
      : "未配置 · 离线模式";
    updateAssistantContext();
  } catch (_err) {
    // 忽略
  }
}

export function stopAssistantGeneration() {
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
}

export async function sendAssistantQuestion(rawText, isRetry = false) {
  if (store.assistantBusy) {
    stopAssistantGeneration();
    return;
  }
  const q = String(rawText ?? assistantInputEl.value).trim();
  if (!q) return;

  if (!isRetry) {
    assistantInputEl.value = "";
    store.assistantMessages.push({ id: `u-${Date.now()}`, role: "user", text: q });
  } else {
    // 重试时移除上一条失败/中断的占位提示，避免重复堆叠
    const last = store.assistantMessages[store.assistantMessages.length - 1];
    if (last && last.retryQuestion) {
      store.assistantMessages.pop();
    }
  }

  setComposerBusy(true);
  renderAssistantMessages();

  const inDraft = store.activePage === "reports" && Boolean(store.activeDraft);
  const payload = {
    question: q,
    history: store.assistantMessages
      .filter((m) => !m.retryQuestion)
      .slice(-8)
      .map((m) => ({ role: m.role, text: m.text })),
  };
  if (inDraft) {
    payload.draft_id = store.activeDraft.draft_id;
  } else if (store.importedArchive) {
    payload.archive_id = store.importedArchive.id;
    const snap = buildSnapshotFromState(
      store.importedArchive.state,
      `检测存档 #${store.importedArchive.seq ?? "—"} (${store.importedArchive.id})`
    );
    if (snap) payload.snapshot = snap;
  } else if (store.importedMeasurement) {
    payload.measurement = store.importedMeasurement;
  } else if (store.lastState) {
    const snap = buildSnapshotFromState(
      store.lastState,
      store.lastState.running ? "实时画面数据" : "定格画面数据"
    );
    if (snap) payload.snapshot = snap;
  }

  activeAbortController = new AbortController();
  const { signal } = activeAbortController;

  try {
    const res = await postJson("/api/assistant/chat", payload, { signal });
    if (res && res.ok) {
      store.assistantMessages.push({
        id: `a-${Date.now()}`,
        role: "assistant",
        text: res.answer || "",
        meta: res.meta || null,
      });
      if (inDraft && store.activeDraft.status !== "archived") {
        await postJson("/api/clinic/draft/update", {
          draft_id: store.activeDraft.draft_id,
          chat: store.assistantMessages.filter((m) => !m.retryQuestion).map((m) => ({ role: m.role, text: m.text })),
        });
        if (res.extracted_details && Object.keys(res.extracted_details).length > 0) {
          store.pendingDetails = { fields: res.extracted_details, sourceText: q };
          renderPendingDetails();
        }
      }
    } else {
      store.assistantMessages.push({
        id: `e-${Date.now()}`,
        role: "assistant",
        text: res?.error?.message || res?.error || "请求失败，请稍后重试。",
        retryQuestion: q,
      });
    }
    renderAssistantMessages();
  } catch (err) {
    const aborted = err && err.name === "AbortError";
    store.assistantMessages.push({
      id: `e-${Date.now()}`,
      role: "assistant",
      text: aborted ? "已停止生成。你可以点击下方按钮重试上次问题。" : "无法连接本地服务，请稍后重试。",
      retryQuestion: q,
    });
    renderAssistantMessages();
  } finally {
    activeAbortController = null;
    setComposerBusy(false);
    assistantInputEl.focus();
  }
}

async function applyPendingDetails() {
  if (!store.pendingDetails || !store.activeDraft || store.activeDraft.status === "archived") return;
  const fields = store.pendingDetails.fields || {};
  const res = await postJson("/api/clinic/draft/update", {
    draft_id: store.activeDraft.draft_id,
    details: fields,
    supplements: [
      {
        text: store.pendingDetails.sourceText || Object.values(fields).join("；"),
        source: "chat",
        fields: Object.keys(fields),
      },
    ],
  });
  store.pendingDetails = null;
  renderPendingDetails();
  if (res && res.ok && res.draft) {
    showToast("已将对话提取的创口详情写入草稿");
    if (onDraftUpdatedRef) onDraftUpdatedRef(res.draft);
    if (onReloadClinicRef) await onReloadClinicRef(false);
  } else {
    showToast(res?.error?.message || res?.error || "写入草稿失败", true);
  }
}

async function saveLlmConfig(clearKey = false) {
  const payload = clearKey
    ? { clear_key: true }
    : {
        base_url: llmBaseUrlEl.value,
        model: llmModelEl.value,
        api_key: llmApiKeyEl.value,
        enabled: llmEnabledEl.checked,
      };
  const res = await postJson("/api/assistant/config", payload);
  if (res && res.ok) {
    llmApiKeyEl.value = "";
    store.assistantConfig = res.config;
    llmKeyStatusEl.textContent = store.assistantConfig.has_api_key
      ? `已配置 (${store.assistantConfig.api_key_preview})`
      : "未配置 · 离线模式";
    updateAssistantContext();
    showToast(clearKey ? "已清除本机 API Key，切回离线规则模式" : "已保存大模型配置（仅存于本机）");
  } else {
    showToast(res?.error?.message || res?.error || "保存模型配置失败", true);
  }
}

export function initAssistant({ onPaint, onDraftUpdated, onReloadClinic }) {
  onPaintRef = onPaint;
  onDraftUpdatedRef = onDraftUpdated;
  onReloadClinicRef = onReloadClinic;

  assistantToggleBtn.addEventListener("click", () => setAssistantOpen(assistantDrawerEl.hidden));
  assistantCloseBtn.addEventListener("click", () => setAssistantOpen(false));
  assistantRulesBtn.addEventListener("click", () => showAssistantSubView(assistantRulesViewEl.hidden ? "rules" : "chat"));
  assistantCfgBtn.addEventListener("click", () => showAssistantSubView(assistantCfgViewEl.hidden ? "cfg" : "chat"));
  assistantRulesBackBtn.addEventListener("click", () => showAssistantSubView("chat"));
  assistantCfgBackBtn.addEventListener("click", () => showAssistantSubView("chat"));
  assistantSendBtn.addEventListener("click", () => sendAssistantQuestion());
  assistantInputEl.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendAssistantQuestion();
    }
  });
  assistantApplyPendingBtn.addEventListener("click", applyPendingDetails);
  assistantDismissPendingBtn.addEventListener("click", () => {
    store.pendingDetails = null;
    renderPendingDetails();
  });
  llmSaveBtn.addEventListener("click", () => saveLlmConfig(false));
  llmClearKeyBtn.addEventListener("click", () => saveLlmConfig(true));
}
