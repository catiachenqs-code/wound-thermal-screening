"""本机页面：实时画面、两个框、三级判定、稳态采集与点温查询。"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import threading
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlparse

from collections import OrderedDict

import cv2
import numpy as np

import app.assistant as assistant_mod
import app.clinic as clinic_mod
import app.engine as eng_mod
from app.engine import Engine, list_cameras
from app.foreground import available_models, foreground_report, solid_mask
from app.probe_camera import probe_devices, probe_ffmpeg_dshow_options
from app.protocol import (
    analyze_hand_pose,
    analyze_thermal_physics,
    encode_anatomical_rois,
    invert_pseudocolor_temps,
    locate_hot_bgr,
    project_anatomical_rois,
    render_isotherm_view,
)


def _configure_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
ARCHIVE_DIR = Path(os.environ.get("CHUANGKOU_ARCHIVE_DIR") or (ROOT.parent.parent.parent / "检测存档"))
_ARCHIVE_ID_RE = re.compile(r"^\d{8}_\d{6}$")
_VALID_ARCHIVE_VIEWS = frozenset({"original", "removed", "compare", "isotherm"})
_VALID_WEIGHT_MODELS = frozenset({"thermal", "u2netp", "u2net", "human"})
_ARCHIVE_RENDER_CACHE: OrderedDict[tuple[str, str, str, str], tuple[bytes, str]] = OrderedDict()
_ARCHIVE_RENDER_LOCK = threading.Lock()
_ARCHIVE_RENDER_CACHE_MAX = 48
ENGINE = Engine()
_STOP_EVENT = threading.Event()
MAX_BODY_BYTES = 1_572_864
LOOPBACK_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})


def _valid_archive_id(archive_id: str) -> bool:
    return bool(_ARCHIVE_ID_RE.fullmatch(str(archive_id or "").strip()))


def _archive_folder(archive_id: str) -> Path | None:
    aid = str(archive_id or "").strip()
    if not _valid_archive_id(aid):
        return None
    root = ARCHIVE_DIR.resolve()
    folder = (root / aid).resolve()
    if not folder.is_relative_to(root) or folder == root or not folder.is_dir():
        return None
    return folder


def _load_archive_record(archive_id: str) -> dict | None:
    folder = _archive_folder(archive_id)
    if folder is None:
        return None
    rec_path = folder / "档案.json"
    try:
        data = json.loads(rec_path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def _archive_image_bytes(archive_id: str, kind: str = "raw") -> tuple[bytes, str] | None:
    folder = _archive_folder(archive_id)
    if folder is None:
        return None
    candidates = (
        (("画面截图.jpg", "image/jpeg"), ("原始热图.png", "image/png"))
        if kind == "screen"
        else (("原始热图.png", "image/png"), ("画面截图.jpg", "image/jpeg"))
    )
    for filename, mime in candidates:
        path = folder / filename
        if path.is_file():
            try:
                return path.read_bytes(), mime
            except OSError:
                continue
    return None


def _render_archive_view(archive_id: str, kind: str = "raw", view: str = "original", weight: str = "thermal") -> tuple[bytes, str] | None:
    safe_view = view if view in _VALID_ARCHIVE_VIEWS else "original"
    safe_weight = weight if weight in _VALID_WEIGHT_MODELS else "thermal"
    if safe_view == "original":
        return _archive_image_bytes(archive_id, kind=kind)
    cache_key = (archive_id, kind, safe_view, safe_weight)
    with _ARCHIVE_RENDER_LOCK:
        cached = _ARCHIVE_RENDER_CACHE.get(cache_key)
        if cached is not None:
            _ARCHIVE_RENDER_CACHE.move_to_end(cache_key)
            return cached
    raw = _archive_image_bytes(archive_id, kind="raw" if kind != "screen" else "screen")
    if raw is None:
        return None
    raw_bytes, _ = raw
    arr = np.frombuffer(raw_bytes, dtype=np.uint8)
    image = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if image is None or image.size == 0:
        return raw
    h, w = image.shape[:2]
    report = foreground_report(image, safe_weight)
    mask = report.get("mask")
    if mask is None and report.get("prob") is not None:
        mask = solid_mask(report["prob"], w, h)
    if safe_view == "removed":
        rendered = ENGINE._cutout(image, mask) if mask is not None else image
    elif safe_view == "compare":
        right = ENGINE._cutout(image, mask) if mask is not None else np.full_like(image, 24)
        gap = np.full((h, 10, 3), 12, np.uint8)
        rendered = np.concatenate([image, gap, right], axis=1)
    else:
        record = _load_archive_record(archive_id) or {}
        st = record.get("state") or {}
        osd_info = invert_pseudocolor_temps(image, mask, st.get("wound_roi"), st.get("ref_roi"))
        est_temps = osd_info.pop("est_temps", None)
        est_ref = osd_info.get("est_ref") or {}
        ref_temp = est_ref.get("mean")
        if ref_temp is None:
            saved_ref = ((st.get("osd") or {}).get("est_ref") or {}).get("mean")
            if isinstance(saved_ref, (int, float)):
                ref_temp = float(saved_ref)
        rendered = render_isotherm_view(image, est_temps, mask, ref_temp=ref_temp)
    ok, buf = cv2.imencode(".jpg", rendered, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
    if not ok:
        return raw
    result = (buf.tobytes(), "image/jpeg")
    with _ARCHIVE_RENDER_LOCK:
        _ARCHIVE_RENDER_CACHE[cache_key] = result
        _ARCHIVE_RENDER_CACHE.move_to_end(cache_key)
        while len(_ARCHIVE_RENDER_CACHE) > _ARCHIVE_RENDER_CACHE_MAX:
            _ARCHIVE_RENDER_CACHE.popitem(last=False)
    return result


def _clean_roi_dict(raw: dict | None) -> dict | None:
    if not isinstance(raw, dict):
        return None
    try:
        x = float(raw["x"])
        y = float(raw["y"])
        w = float(raw["w"])
        h = float(raw["h"])
    except (KeyError, TypeError, ValueError):
        return None
    w = min(1.0, max(0.03, w))
    h = min(1.0, max(0.03, h))
    x = min(1.0 - w, max(0.0, x))
    y = min(1.0 - h, max(0.0, y))
    return {"x": x, "y": y, "w": w, "h": h}


def _invalidate_archive_cache(archive_id: str) -> None:
    with _ARCHIVE_RENDER_LOCK:
        for k in [k for k in _ARCHIVE_RENDER_CACHE if k[0] == archive_id]:
            _ARCHIVE_RENDER_CACHE.pop(k, None)


def _recompute_archive_rois(body: dict) -> dict:
    aid = str(body.get("id") or "").strip()
    mode = str(body.get("mode") or "roi").strip()
    weight = str(body.get("weight") or "thermal").strip()
    safe_weight = weight if weight in _VALID_WEIGHT_MODELS else "thermal"
    detail = _archive_detail(aid)
    if not detail.get("ok"):
        return detail
    raw = _archive_image_bytes(aid, kind="raw")
    if raw is None:
        return {"ok": False, "error": {"code": "missing_image", "message": "未找到存档原图"}}
    arr = np.frombuffer(raw[0], dtype=np.uint8)
    image = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if image is None or image.size == 0:
        return {"ok": False, "error": {"code": "decode_failed", "message": "存档原图解码失败"}}
    h, w = image.shape[:2]
    report = foreground_report(image, safe_weight)
    mask = report.get("mask")
    if mask is None and report.get("prob") is not None:
        mask = solid_mask(report["prob"], w, h)
    st = dict(detail.get("state") or {})
    pose = analyze_hand_pose(mask) or st.get("pose")
    anchor_in = body.get("anchor") if isinstance(body.get("anchor"), dict) else None
    active_w = _clean_roi_dict(body.get("wound")) or _clean_roi_dict(st.get("wound_roi"))
    active_r = _clean_roi_dict(body.get("ref")) or _clean_roi_dict(st.get("ref_roi"))
    note = ""
    anchor_out = anchor_in
    is_auto = bool(st.get("auto", True))

    if mode == "auto":
        found = locate_hot_bgr(image, mask)
        if not found:
            return {"ok": False, "error": {"code": "no_hotspot", "message": "未在当前存档画面中定位到有效热区"}}
        active_w = _clean_roi_dict(found[0])
        active_r = _clean_roi_dict(found[1])
        is_auto = True
        if pose is not None and active_w and active_r:
            anchor_out = encode_anatomical_rois(pose, active_w, active_r)
        note = "已重新从存档伪彩画面自动定位高温区（橙框）与对照区（蓝框）。"
    elif mode == "align_pose":
        if pose is None:
            return {"ok": False, "error": {"code": "no_pose", "message": "当前存档画面未检测到清晰的手部轮廓，无法按姿态对齐"}}
        if anchor_in is not None:
            projected = project_anatomical_rois(pose, anchor_in)
            if projected is None:
                return {"ok": False, "error": {"code": "project_failed", "message": "无法投影基准框选到当前手部姿态"}}
            active_w = _clean_roi_dict(projected[0])
            active_r = _clean_roi_dict(projected[1])
            anchor_out = anchor_in
            note = f"已按当前手掌质心与主轴（{pose.get('angle_deg', 0):+.0f}°）对齐创口框与对照框。"
        elif active_w and active_r:
            anchor_out = encode_anatomical_rois(pose, active_w, active_r)
            note = f"已按当前手掌质心与主轴（{pose.get('angle_deg', 0):+.0f}°）对齐并记住解剖位置，切到其他存档可继续一键对齐。"
        else:
            found = locate_hot_bgr(image, mask)
            if not found:
                return {"ok": False, "error": {"code": "no_roi", "message": "尚未记录基准框选位置，请先框选一次创口和对照区"}}
            active_w = _clean_roi_dict(found[0])
            active_r = _clean_roi_dict(found[1])
            anchor_out = encode_anatomical_rois(pose, active_w, active_r)
            note = f"已按当前手掌质心与主轴（{pose.get('angle_deg', 0):+.0f}°）定位并记住解剖位置。"
        is_auto = False
    else:
        if not active_w or not active_r:
            return {"ok": False, "error": {"code": "invalid_roi", "message": "ROI 参数格式无效"}}
        is_auto = False
        if pose is not None:
            anchor_out = encode_anatomical_rois(pose, active_w, active_r)
        note = "已按手动框选区域重新反演存档温差。"

    osd_info = invert_pseudocolor_temps(image, mask, active_w, active_r)
    est_temps = osd_info.pop("est_temps", None)
    distance_mm = float(st.get("distance_mm") or 300)
    physics = None
    if est_temps is not None and active_w and active_r:
        try:
            physics = analyze_thermal_physics(est_temps, active_w, active_r, distance_mm, body_mask=mask)
        except Exception:
            physics = st.get("physics")
    st["wound_roi"] = active_w
    st["ref_roi"] = active_r
    st["auto"] = is_auto
    st["pose"] = pose
    st["osd"] = osd_info
    st["has_anchor"] = bool(osd_info.get("osd_max") is not None or osd_info.get("osd_cal") is not None)
    st["wound"] = osd_info.get("est_wound")
    st["ref"] = osd_info.get("est_ref")
    st["delta"] = osd_info.get("est_delta")
    st["delta_max"] = osd_info.get("est_delta_max")
    st["physics"] = physics
    st["note"] = note
    st["message"] = note
    if mask is not None:
        st["mask_fraction"] = round(float(mask.mean()), 3)

    meas = dict(detail.get("measurement") or {})
    metrics = dict(meas.get("metrics") or {})
    est_w = osd_info.get("est_wound") or {}
    est_r = osd_info.get("est_ref") or {}
    metrics["estimated_delta_t_c"] = osd_info.get("est_delta")
    metrics["estimated_t_wound_mean_c"] = est_w.get("mean")
    metrics["estimated_t_ref_far_c"] = est_r.get("mean")
    if st.get("mask_fraction") is not None:
        metrics["area_ratio"] = st["mask_fraction"]
    meas["metrics"] = metrics
    detail["state"] = st
    detail["measurement"] = meas
    detail["analysis"] = clinic_mod.thermal_analyze(meas)
    detail["anchor"] = anchor_out
    _invalidate_archive_cache(aid)
    return detail


def _attach_archive_image(measurement: dict, archive_id: str) -> dict:
    out = dict(measurement)
    if (out.get("frame_image") or {}).get("base64"):
        return out
    if (raw_img_res := _archive_image_bytes(archive_id, kind="raw")) is not None:
        raw_bytes, mime = raw_img_res
    else:
        return out
    out["frame_image"] = {
        "mime": mime,
        "base64": base64.b64encode(raw_bytes).decode("ascii"),
    }
    return out


def _archive_index_by_measurement() -> dict[str, dict]:
    """建立 measurement_id -> 检测存档文件元数据映射，供历史草稿关联原始红外图与截图。"""
    root = ARCHIVE_DIR
    if not root.is_dir():
        return {}
    index: dict[str, dict] = {}
    try:
        dirs = sorted(p.name for p in root.iterdir() if p.is_dir() and _valid_archive_id(p.name))
    except OSError:
        return {}
    for name in dirs:
        record = _load_archive_record(name)
        if record is None:
            continue
        meas = record.get("measurement") or {}
        mid = str(meas.get("measurement_id") or "").strip()
        if not mid:
            continue
        folder = root / name
        has_raw = (folder / "原始热图.png").is_file()
        has_shot = (folder / "画面截图.jpg").is_file()
        raw_url, screen_url = _archive_image_urls(name)
        index[mid] = {
            "archive_id": name,
            "has_raw_image": has_raw,
            "has_screenshot": has_shot,
            "raw_image_url": raw_url if has_raw else "",
            "screenshot_url": screen_url if has_shot else "",
        }
    return index


def _panel_text(st: dict) -> str:
    """把左侧面板的全部读数整理成只读上下文文本（实时、定格或已导入存档）。"""

    def fmt(v, unit="°C", nd=2):
        return f"{v:.{nd}f} {unit}" if isinstance(v, (int, float)) else "—"

    osd = st.get("osd") or {}
    phys = st.get("physics") or {}
    wound = st.get("wound") or {}
    ref = st.get("ref") or {}
    est_w = osd.get("est_wound") or {}
    est_r = osd.get("est_ref") or {}
    lines = [
        f"采集状态：{'运行中' if st.get('running') else '已停止/存档回看'} · {st.get('capture_backend') or st.get('source_label') or '—'}",
        f"来源：{st.get('source_label') or '—'}；工作距离 {st.get('distance_mm') or '—'} mm；发射率 {st.get('emissivity') or '—'}",
        f"判定口径：{st.get('grade_text') or '—'}",
        f"创口区均温 Tw：{fmt(wound.get('mean'))}（峰值 {fmt(wound.get('max'))}）；反演估计 {fmt(est_w.get('mean'))}",
        f"对照皮肤 Tref：{fmt(ref.get('mean'))}；反演估计 {fmt(est_r.get('mean'))}",
        f"相对温差 ΔT：{fmt(st.get('delta'))}（峰值 {fmt(st.get('delta_max'))}）；反演 ΔT {fmt(osd.get('est_delta'))}（峰值 {fmt(osd.get('est_delta_max'))}）",
        f"OSD 锚点：Max {fmt(osd.get('osd_max'))} / Cal {fmt(osd.get('osd_cal'))}；全图最高温 {fmt(st.get('frame_max'))}",
        f"反演分级：{osd.get('est_grade_text') or '—'}",
    ]
    if phys:
        lines.append(
            "空间热扩散：形态 "
            + str(phys.get("pattern") or "—")
            + f"；半高热斑面积 {fmt(phys.get('hot_area_mm2'), 'mm²', 1)}"
            + f"；等效直径 {fmt(phys.get('equiv_diam_mm'), 'mm', 1)}"
            + f"；径向衰减斜率 {fmt(phys.get('decay_slope'), '°C/mm', 3)}"
            + f"；热晕扩散比 {fmt(phys.get('halo_ratio'), '×', 2)}"
            + f"；形态长宽比 {fmt(phys.get('elongation'), '', 2)}"
        )
        profile = phys.get("radial_profile") or []
        if profile:
            lines.append(
                "径向温差剖面：" + "；".join(
                    f"r={p.get('r_mm')}mm Δ{p.get('delta'):+.2f}°C"
                    for p in profile[:6]
                    if isinstance(p, dict) and isinstance(p.get("delta"), (int, float))
                )
            )
    lines.append(
        f"分割：{st.get('weight_label') or '—'} · 置信度 {fmt(st.get('mask_confidence'), '', 2)} · 占比 {fmt((st.get('mask_fraction') or 0) * 100, '%', 0)}；异常热区 {st.get('region_count') or 0} 处"
    )
    if st.get("note"):
        lines.append(f"画面提示：{st['note']}")
    return "\n".join("  " + line for line in lines)


def _snapshot_from_state(st: dict, label: str = "") -> dict:
    osd = st.get("osd") or {}
    wound = st.get("wound") or {}
    ref = st.get("ref") or {}
    return {
        "label": label or ("实时画面数据" if st.get("running") else "定格画面数据（左侧面板）"),
        "grade_text": st.get("grade_text") or "",
        "wound_mean": wound.get("mean"),
        "wound_max": wound.get("max"),
        "ref_mean": ref.get("mean"),
        "delta": st.get("delta"),
        "delta_max": st.get("delta_max"),
        "est_delta": osd.get("est_delta"),
        "osd_cal": osd.get("osd_cal"),
        "osd_max": osd.get("osd_max"),
        "frame_max": st.get("frame_max"),
        "panel_text": _panel_text(st),
    }


def _snapshot_from_measurement(m: dict, label: str = "当前草稿测量数据") -> dict:
    metrics = m.get("metrics") or {}
    tw = metrics.get("t_wound_mean_c") if metrics.get("t_wound_mean_c") is not None else metrics.get("estimated_t_wound_mean_c")
    tr = metrics.get("t_ref_far_c") if metrics.get("t_ref_far_c") is not None else metrics.get("estimated_t_ref_far_c")
    dt = metrics.get("delta_t_c") if metrics.get("delta_t_c") is not None else metrics.get("estimated_delta_t_c")
    lines = [
        f"测量编号：{m.get('measurement_id') or '—'}",
        f"采集口径：{(m.get('device') or {}).get('capture_mode') or '—'}；工作距离 {(m.get('device') or {}).get('distance_m') or '—'} m；发射率 {(m.get('device') or {}).get('emissivity') or '—'}",
        f"创口区均温 Tw：{tw if tw is not None else '—'} °C；对照皮肤 Tref：{tr if tr is not None else '—'} °C；相对温差 ΔT：{dt if dt is not None else '—'} °C",
        f"全图最高温：{metrics.get('t_max_c') if metrics.get('t_max_c') is not None else '—'} °C；掩膜占比：{metrics.get('area_ratio') if metrics.get('area_ratio') is not None else '—'}",
    ]
    return {
        "label": label,
        "grade_text": "半定量（伪彩反演）" if metrics.get("delta_t_c") is None else "实测温度矩阵",
        "wound_mean": tw,
        "wound_max": metrics.get("t_wound_max_c"),
        "ref_mean": tr,
        "delta": dt,
        "est_delta": metrics.get("estimated_delta_t_c"),
        "frame_max": metrics.get("t_max_c"),
        "panel_text": "\n".join("  " + x for x in lines),
    }


def _enrich_draft(draft: dict, arch_map: dict[str, dict] | None = None) -> dict:
    if not isinstance(draft, dict):
        return draft
    mapping = _archive_index_by_measurement() if arch_map is None else arch_map
    mid = str(draft.get("measurement_id") or "").strip()
    meta = mapping.get(mid)
    if meta:
        draft["archive_id"] = meta["archive_id"]
        draft["has_raw_image"] = meta["has_raw_image"]
        draft["has_screenshot"] = meta["has_screenshot"]
        draft["raw_image_url"] = meta["raw_image_url"]
        draft["screenshot_url"] = meta["screenshot_url"]
        if meta["has_raw_image"] or meta["has_screenshot"]:
            draft["has_frame_image"] = True
    else:
        draft.setdefault("has_raw_image", False)
        draft.setdefault("has_screenshot", False)
        draft.setdefault("raw_image_url", "")
        draft.setdefault("screenshot_url", "")
    return draft


def _import_archives_to_patient(patient_ref: str, archive_ids: list[str]) -> dict:
    ref = str(patient_ref or "").strip()
    if not ref:
        return {"ok": False, "error": {"code": "missing_patient_ref", "message": "请选择目标患者档案"}}
    clean_ids: list[str] = []
    seen: set[str] = set()
    for raw_id in archive_ids or []:
        aid = str(raw_id or "").strip()
        if aid and aid not in seen:
            clean_ids.append(aid)
            seen.add(aid)
    if not clean_ids:
        return {"ok": False, "error": {"code": "missing_archives", "message": "请至少勾选 1 条检测存档"}}

    imported = 0
    skipped = 0
    errors: list[str] = []
    for aid in clean_ids:
        detail = _archive_detail(aid)
        if not detail.get("ok"):
            errors.append(f"{aid}: {detail.get('error', {}).get('message', '读取存档失败')}")
            continue
        st = detail.get("state") or {}
        meas = dict(detail.get("measurement") or {})
        metrics = dict(meas.get("metrics") or {})
        if not meas.get("captured_at") and detail.get("saved_at"):
            meas["captured_at"] = detail["saved_at"]
        if not st.get("has_temperature"):
            if metrics.get("estimated_delta_t_c") is None and st.get("delta") is not None:
                metrics["estimated_delta_t_c"] = st.get("delta")
            if metrics.get("estimated_t_wound_mean_c") is None and (st.get("wound") or {}).get("mean") is not None:
                metrics["estimated_t_wound_mean_c"] = (st.get("wound") or {}).get("mean")
            if metrics.get("estimated_t_ref_far_c") is None and (st.get("ref") or {}).get("mean") is not None:
                metrics["estimated_t_ref_far_c"] = (st.get("ref") or {}).get("mean")
        meas["metrics"] = metrics
        meas["patient_ref"] = ref
        analysis = clinic_mod.thermal_analyze(meas)
        res = clinic_mod.archive_add_measurement_record(
            ref,
            meas,
            analysis=analysis,
            allow_semi_quantitative=True,
        )
        if res.get("ok"):
            imported += 1
        elif (res.get("error") or {}).get("code") == "measurement_exists":
            skipped += 1
        else:
            errors.append(f"{aid}: {(res.get('error') or {}).get('message', '导入失败')}")

    return {
        "ok": True if (imported > 0 or skipped > 0 or not errors) else False,
        "patient_ref": ref,
        "total": len(clean_ids),
        "imported": imported,
        "skipped": skipped,
        "errors": errors,
    }


def _archive_image_urls(archive_id: str) -> tuple[str, str]:
    qid = quote(archive_id, safe="")
    return (
        f"/api/clinic/archive/image?id={qid}&kind=raw",
        f"/api/clinic/archive/image?id={qid}&kind=screen",
    )


def _archive_list() -> dict:
    root = ARCHIVE_DIR
    if not root.is_dir():
        return {"ok": True, "archive_dir": str(root), "count": 0, "archives": []}
    try:
        dirs = sorted(p.name for p in root.iterdir() if p.is_dir() and _valid_archive_id(p.name))
    except OSError:
        return {"ok": False, "error": {"code": "archive_read_error", "message": "无法读取检测存档目录"}, "archive_dir": str(root)}
    items: list[dict] = []
    for pos, name in enumerate(dirs, start=1):
        record = _load_archive_record(name)
        if record is None:
            continue
        st = record.get("state") or {}
        osd = st.get("osd") or {}
        phys = st.get("physics") or {}
        wound = st.get("wound") or {}
        ref = st.get("ref") or {}
        meas = record.get("measurement") or {}
        analysis = record.get("analysis") or {}
        seq = record.get("seq")
        if not isinstance(seq, int) or seq < 1:
            seq = pos
        raw_url, screen_url = _archive_image_urls(name)
        folder = root / name
        items.append(
            {
                "id": name,
                "seq": seq,
                "saved_at": record.get("saved_at"),
                "grade_text": record.get("grade_text") or st.get("grade_text") or "",
                "has_temperature": bool(st.get("has_temperature")),
                "wound_mean": wound.get("mean"),
                "ref_mean": ref.get("mean"),
                "delta": st.get("delta"),
                "delta_max": st.get("delta_max"),
                "osd_cal": osd.get("osd_cal"),
                "osd_max": osd.get("osd_max"),
                "est_grade_text": osd.get("est_grade_text") or "",
                "frame_max": st.get("frame_max"),
                "pattern": phys.get("pattern") or "",
                "measurement_id": meas.get("measurement_id") or f"ARCH-{name}",
                "quality_gate": "passed" if (analysis.get("ok") and analysis.get("quality_gate") == "passed") else "blocked",
                "has_raw_image": (folder / "原始热图.png").is_file(),
                "has_screenshot": (folder / "画面截图.jpg").is_file(),
                "raw_image_url": raw_url,
                "screenshot_url": screen_url,
            }
        )
    items.sort(key=lambda a: a["id"])
    used: set[int] = set()
    for a in items:
        if a["seq"] in used:
            n = a["seq"]
            while n in used:
                n += 1
            a["seq"] = n
        used.add(a["seq"])
    items.sort(key=lambda a: a["id"], reverse=True)
    return {"ok": True, "archive_dir": str(root), "count": len(items), "archives": items}


def _archive_detail(archive_id: str) -> dict:
    aid = str(archive_id or "").strip()
    folder = _archive_folder(aid)
    if folder is None:
        return {"ok": False, "error": {"code": "archive_not_found", "message": f"未找到存档：{aid}"}}
    record = _load_archive_record(aid)
    if record is None:
        return {"ok": False, "error": {"code": "archive_corrupt", "message": f"存档 JSON 无法解析：{aid}"}}
    st = record.get("state") or {}
    meas = record.get("measurement") or {}
    if not isinstance(meas, dict) or not meas:
        meas = {"schema_version": "1.0", "measurement_id": f"ARCH-{aid}", "metrics": {}}
    if not meas.get("measurement_id"):
        meas["measurement_id"] = f"ARCH-{aid}"
    analysis = clinic_mod.thermal_analyze(meas)
    raw_url, screen_url = _archive_image_urls(aid)
    return {
        "ok": True,
        "id": aid,
        "seq": record.get("seq"),
        "saved_at": record.get("saved_at"),
        "grade_text": record.get("grade_text") or st.get("grade_text") or "",
        "archive_dir": str(ARCHIVE_DIR),
        "state": st,
        "measurement": meas,
        "analysis": analysis,
        "has_raw_image": (folder / "原始热图.png").is_file(),
        "has_screenshot": (folder / "画面截图.jpg").is_file(),
        "raw_image_url": raw_url,
        "screenshot_url": screen_url,
    }


def _import_all_archives_as_drafts() -> dict:
    listing = _archive_list()
    if not listing.get("ok"):
        return listing
    archives = list(reversed(listing.get("archives") or []))
    existing_ids: set[str] = set()
    with clinic_mod.connect() as db:
        for row in db.execute("SELECT measurement_id FROM drafts").fetchall():
            if row["measurement_id"]:
                existing_ids.add(str(row["measurement_id"]))
    created = 0
    skipped = 0
    errors: list[str] = []
    for item in archives:
        aid = item["id"]
        detail = _archive_detail(aid)
        if not detail.get("ok"):
            errors.append(f"{aid}: {detail.get('error', {}).get('message', '读取失败')}")
            continue
        meas = dict(detail["measurement"])
        mid = str(meas.get("measurement_id") or "")
        if mid in existing_ids:
            skipped += 1
            continue
        meas = _attach_archive_image(meas, aid)
        saved = str(detail.get("saved_at") or aid).replace("T", " ")[:16]
        seq = detail.get("seq") or item.get("seq") or ""
        title = f"检测存档 #{seq} ({saved})" if seq else f"检测存档 {saved}"
        res = clinic_mod.draft_create(title, meas)
        if res.get("ok"):
            created += 1
            existing_ids.add(mid)
        else:
            errors.append(f"{aid}: {res.get('error', {}).get('message', '创建草稿失败')}")
    return {
        "ok": True,
        "archive_dir": str(ARCHIVE_DIR),
        "total": len(archives),
        "created": created,
        "skipped": skipped,
        "errors": errors,
    }
FAVICON_SVG = (
    b'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">'
    b'<rect width="32" height="32" rx="7" fill="#13171e"/>'
    b'<circle cx="16" cy="16" r="9" fill="none" stroke="#ffb020" stroke-width="2.2"/>'
    b'<circle cx="16" cy="16" r="3.5" fill="#ff6347"/>'
    b'<path d="M16 3v5M16 24v5M3 16h5M24 16h5" stroke="#6bc2ff" stroke-width="2" stroke-linecap="round"/>'
    b"</svg>"
)


class _PayloadTooLarge(ValueError):
    pass


class _Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        if args and str(args[1]).startswith("2"):
            return
        super().log_message(fmt, *args)

    def _parse_host_port(self, raw_host: str) -> tuple[str, int | None]:
        val = str(raw_host or "").strip()
        if not val:
            return "", None
        parsed = urlparse(f"http://{val}")
        return (parsed.hostname or "").lower(), parsed.port

    def _is_same_origin(self) -> tuple[bool, str]:
        host_hdr = self.headers.get("Host", "").strip()
        host_name, host_port = self._parse_host_port(host_hdr)
        if host_name and host_name not in LOOPBACK_HOSTS:
            return False, f"禁止非回环 Host 访问：{host_name}"

        origin = self.headers.get("Origin", "").strip()
        if origin:
            if origin.lower() == "null":
                return False, "禁止 null Origin 跨站访问"
            p = urlparse(origin)
            o_host = (p.hostname or "").lower()
            if p.scheme not in ("http", "https") or o_host not in LOOPBACK_HOSTS:
                return False, f"禁止跨站 Origin：{origin}"
            if host_port is not None and p.port is not None and p.port != host_port:
                return False, f"Origin 端口不匹配：{origin}"
            return True, ""

        referer = self.headers.get("Referer", "").strip()
        if referer:
            p = urlparse(referer)
            r_host = (p.hostname or "").lower()
            if p.scheme not in ("http", "https") or r_host not in LOOPBACK_HOSTS:
                return False, f"禁止跨站 Referer：{referer}"
            if host_port is not None and p.port is not None and p.port != host_port:
                return False, f"Referer 端口不匹配：{referer}"
        return True, ""

    def _guard_origin(self) -> bool:
        ok, reason = self._is_same_origin()
        if not ok:
            self._json({"ok": False, "error": {"code": "forbidden_origin", "message": reason}}, 403)
            return False
        return True

    def _serve_static_js(self, path: str) -> None:
        rel = path.removeprefix("/static/").lstrip("/")
        if not rel.endswith(".js") or ".." in rel:
            self.send_error(404)
            return
        static_root = STATIC.resolve()
        candidate = (static_root / rel).resolve()
        if not candidate.is_relative_to(static_root) or not candidate.is_file():
            self.send_error(404)
            return
        self._file(candidate, "text/javascript; charset=utf-8")

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = parsed.path
        if path.startswith(("/api/clinic/", "/api/assistant/", "/api/records", "/api/probe")):
            if not self._guard_origin():
                return
        if path in ("/", "/index.html"):
            self._file(STATIC / "index.html", "text/html; charset=utf-8")
        elif path == "/static/app.css":
            self._file(STATIC / "app.css", "text/css; charset=utf-8")
        elif path == "/static/app.js":
            self._file(STATIC / "app.js", "text/javascript; charset=utf-8")
        elif path.startswith("/static/js/"):
            self._serve_static_js(path)
        elif path == "/favicon.ico":
            self._bytes(FAVICON_SVG, "image/svg+xml", cache="public, max-age=3600")
        elif path == "/api/devices":
            self._json({"devices": list_cameras(), "models": available_models()})
        elif path == "/api/probe":
            self._probe()
        elif path == "/api/state":
            self._json(ENGINE.state())
        elif path == "/api/records":
            self._json(ENGINE.list_records())
        elif path == "/api/records.csv":
            self._csv_export()
        elif path == "/api/clinic/summary":
            summary = clinic_mod.clinic_summary()
            arch_map = _archive_index_by_measurement()
            for item in summary.get("drafts") or []:
                _enrich_draft(item, arch_map)
            self._json(summary)
        elif path == "/api/clinic/draft":
            qs = parse_qs(parsed.query)
            draft_id = qs.get("draft_id", [""])[0]
            res = clinic_mod.draft_get(draft_id)
            if res.get("ok") and res.get("draft"):
                _enrich_draft(res["draft"])
            self._json(res)
        elif path == "/api/clinic/patient/history":
            qs = parse_qs(parsed.query)
            ref = qs.get("patient_ref", [""])[0]
            hist = clinic_mod.archive_history(ref, limit=100)
            arch_map = _archive_index_by_measurement()
            for item in hist.get("measurements") or []:
                meta = arch_map.get(str(item.get("measurement_id") or "").strip())
                if meta:
                    item["archive_id"] = meta["archive_id"]
                    item["has_raw_image"] = meta["has_raw_image"]
                    item["has_screenshot"] = meta["has_screenshot"]
                    item["raw_image_url"] = meta["raw_image_url"]
                    item["screenshot_url"] = meta["screenshot_url"]
            rpts = clinic_mod.report_list(ref)
            self._json({**hist, "reports": rpts.get("reports") or []})
        elif path == "/api/clinic/measurement":
            try:
                m = clinic_mod.measurement_from_engine(ENGINE, include_image=False)
                analysis = clinic_mod.thermal_analyze(m)
                self._json({"ok": True, "measurement": m, "analysis": analysis})
            except RuntimeError as exc:
                self._json({"ok": False, "error": {"code": "no_frame", "message": str(exc)}}, 409)
        elif path == "/api/clinic/example":
            ex_path = ROOT.parent / "examples" / "measurement.json"
            if not ex_path.exists():
                self._json({"ok": False, "error": {"code": "missing_example", "message": "未找到示例测量文件"}}, 404)
            else:
                m = json.loads(ex_path.read_text(encoding="utf-8"))
                analysis = clinic_mod.thermal_analyze(m)
                self._json({"ok": True, "measurement": m, "analysis": analysis})
        elif path == "/api/clinic/archives":
            self._json(_archive_list())
        elif path == "/api/clinic/archive":
            qs = parse_qs(parsed.query)
            res = _archive_detail(qs.get("id", [""])[0])
            self._json(res, 200 if res.get("ok") else 404)
        elif path == "/api/clinic/archive/image":
            qs = parse_qs(parsed.query)
            aid = qs.get("id", [""])[0]
            kind = qs.get("kind", ["raw"])[0]
            view = qs.get("view", ["original"])[0]
            weight = qs.get("weight", ["thermal"])[0]
            img = _render_archive_view(aid, kind=kind, view=view, weight=weight)
            if img is None:
                self.send_error(404)
            else:
                data, mime = img
                self._bytes(data, mime, cache="no-cache")
        elif path == "/api/clinic/evidence":
            qs = parse_qs(parsed.query)
            self._json(clinic_mod.evidence_search(qs.get("q", [""])[0], qs.get("scenario", [""])[0]))
        elif path == "/api/assistant/rules":
            self._json(
                {
                    "ok": True,
                    "rules": assistant_mod.rules_for_ui(),
                    "config": assistant_mod.load_llm_config(mask_secret=True),
                }
            )
        elif path == "/api/assistant/config":
            self._json({"ok": True, "config": assistant_mod.load_llm_config(mask_secret=True)})
        elif path.startswith("/api/clinic/report/"):
            report_id = path.split("/api/clinic/report/", 1)[1].strip("/")
            content = clinic_mod.read_report_html(report_id)
            if content is None:
                self.send_error(404)
            else:
                self._bytes(content, "text/html; charset=utf-8", cache="no-store")
        elif path == "/api/point":
            qs = parse_qs(parsed.query)
            try:
                x = float(qs.get("x", ["0.5"])[0])
                y = float(qs.get("y", ["0.5"])[0])
            except ValueError:
                self._json({"ok": False, "error": "坐标无效"}, 400)
                return
            self._json(ENGINE.point_temp(x, y))
        elif path == "/stream.mjpg":
            self._stream()
        else:
            self.send_error(404)

    def do_POST(self) -> None:
        if not self._guard_origin():
            return
        path = urlparse(self.path).path
        try:
            body = self._body()
        except _PayloadTooLarge as exc:
            self._json({"ok": False, "error": str(exc)}, 413)
            return
        except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as exc:
            self._json({"ok": False, "error": str(exc) if isinstance(exc, ValueError) else "请求不是有效 JSON"}, 400)
            return
        if path == "/api/start":
            source = str(body.get("source", ""))
            ENGINE.start(source)
            self._json({"ok": True, "state": ENGINE.state()})
        elif path == "/api/stop":
            ENGINE.stop()
            self._json({"ok": True, "state": ENGINE.state()})
        elif path == "/api/roi":
            try:
                ENGINE.set_rois(body.get("wound"), body.get("ref"), manual=bool(body.get("manual")))
            except (KeyError, TypeError, ValueError):
                self._json({"ok": False, "error": "ROI 参数格式无效"}, 400)
                return
            self._json({"ok": True, "state": ENGINE.state()})
        elif path == "/api/auto":
            ENGINE.set_auto(bool(body.get("enabled", True)))
            self._json({"ok": True, "state": ENGINE.state()})
        elif path == "/api/region":
            try:
                index = int(body.get("index", 0))
            except (TypeError, ValueError):
                self._json({"ok": False, "error": "区域索引无效"}, 400)
                return
            ENGINE.select_region(index)
            self._json({"ok": True, "state": ENGINE.state()})
        elif path == "/api/measure":
            self._json(ENGINE.start_measure())
        elif path == "/api/unlock":
            self._json(ENGINE.unlock_measure())
        elif path == "/api/weight":
            ENGINE.set_weight(str(body.get("model", "u2netp")))
            self._json({"ok": True, "models": available_models(), "state": ENGINE.state()})
        elif path == "/api/view":
            ENGINE.set_view(str(body.get("mode", "original")))
            self._json({"ok": True, "state": ENGINE.state()})
        elif path == "/api/distance":
            try:
                ENGINE.set_distance(float(body.get("mm", 300)))
            except (TypeError, ValueError):
                self._json({"ok": False, "error": "距离数值无效"}, 400)
                return
            self._json({"ok": True, "state": ENGINE.state()})
        elif path == "/api/emissivity":
            try:
                ENGINE.set_emissivity(float(body.get("value", 0.98)))
            except (TypeError, ValueError):
                self._json({"ok": False, "error": "发射率数值无效"}, 400)
                return
            self._json({"ok": True, "state": ENGINE.state()})
        elif path == "/api/save":
            self._json(
                ENGINE.save_record(
                    group=str(body.get("group", "日常初筛")),
                    ntc_delta=body.get("ntc_delta"),
                )
            )
        elif path == "/api/replay":
            self._json(
                ENGINE.load_capture(
                    str(body.get("npy_path", "")),
                    wound_px=str(body.get("wound_px", "")),
                    ref_px=str(body.get("ref_px", "")),
                )
            )
        elif path == "/api/align_pose":
            self._json(ENGINE.align_rois_to_pose())
        elif path == "/api/raw_calib":
            try:
                ENGINE.set_raw_calibration(float(body.get("scale", 0.01)), float(body.get("offset", 0.0)), persist=True)
            except (TypeError, ValueError):
                self._json({"ok": False, "error": "标定参数无效"}, 400)
                return
            self._json({"ok": True, "state": ENGINE.state()})
        elif path == "/api/clinic/draft/create":
            archive_id = str(body.get("archive_id") or "").strip()
            measurement = body.get("measurement")
            if archive_id and measurement is None:
                detail = _archive_detail(archive_id)
                if not detail.get("ok"):
                    self._json(detail, 404)
                    return
                measurement = detail["measurement"]
            if measurement is None:
                try:
                    measurement = clinic_mod.measurement_from_engine(ENGINE)
                except RuntimeError as exc:
                    self._json({"ok": False, "error": {"code": "no_frame", "message": str(exc)}}, 409)
                    return
            if archive_id and isinstance(measurement, dict):
                measurement = _attach_archive_image(measurement, archive_id)
            res = clinic_mod.draft_create(str(body.get("title") or ""), measurement, body.get("details"))
            if res.get("ok") and res.get("draft"):
                _enrich_draft(res["draft"])
            self._json(res)
        elif path == "/api/clinic/archives/import_drafts":
            self._json(_import_all_archives_as_drafts())
        elif path == "/api/clinic/archive/recompute":
            res = _recompute_archive_rois(body)
            self._json(res, 200 if res.get("ok") else 400)
        elif path == "/api/clinic/patient/create":
            self._json(
                clinic_mod.patient_create_auto(
                    display_name=body.get("display_name"),
                    notes=str(body.get("notes") or ""),
                )
            )
        elif path == "/api/clinic/patient/import_archive":
            raw_ids = body.get("archive_ids")
            if isinstance(raw_ids, list):
                ids = [str(x) for x in raw_ids]
            elif body.get("archive_id"):
                ids = [str(body.get("archive_id"))]
            else:
                ids = []
            res = _import_archives_to_patient(str(body.get("patient_ref") or ""), ids)
            self._json(res, 200 if res.get("ok") else 400)
        elif path == "/api/clinic/draft/update":
            self._json(clinic_mod.draft_update(body))
        elif path == "/api/clinic/draft/delete":
            self._json(clinic_mod.draft_delete(str(body.get("draft_id") or "")))
        elif path == "/api/clinic/draft/photo":
            self._handle_draft_photo(body)
        elif path == "/api/clinic/draft/archive":
            self._json(
                clinic_mod.draft_archive(
                    str(body.get("draft_id") or ""),
                    patient_ref=str(body.get("patient_ref") or "").strip() or None,
                )
            )
        elif path == "/api/clinic/analyze":
            m = body.get("measurement")
            if not isinstance(m, dict):
                self._json({"ok": False, "error": {"code": "invalid_measurement", "message": "请提供有效测量 JSON 对象"}}, 400)
                return
            self._json(clinic_mod.thermal_analyze(m))
        elif path == "/api/assistant/config":
            cfg = assistant_mod.save_llm_config(body)
            self._json({"ok": True, "config": cfg})
        elif path == "/api/assistant/chat":
            question = str(body.get("question") or "")
            history = body.get("history") if isinstance(body.get("history"), list) else []
            draft_ctx = body.get("draft") if isinstance(body.get("draft"), dict) else None
            measurement = body.get("measurement") if isinstance(body.get("measurement"), dict) else None
            snapshot_ctx = body.get("snapshot") if isinstance(body.get("snapshot"), dict) else None
            archive_id = str(body.get("archive_id") or "").strip()
            if archive_id:
                record = _load_archive_record(archive_id)
                if record is not None and isinstance(record.get("state"), dict):
                    seq = record.get("seq")
                    label = f"检测存档 #{seq} ({archive_id})" if seq else f"检测存档 ({archive_id})"
                    snapshot_ctx = _snapshot_from_state(record["state"], label=label)
                    # 已加载检测存档时直接以存档面板读数为上下文，避免误入质量门禁阻断分支
                    measurement = None
            if body.get("draft_id") and (draft_ctx is None or measurement is None):
                got = clinic_mod.draft_get(str(body.get("draft_id")))
                if got.get("ok") and got.get("draft"):
                    draft_ctx = got["draft"]
                    if measurement is None:
                        measurement = got["draft"].get("measurement")
                    if snapshot_ctx is None:
                        arch_map = _archive_index_by_measurement()
                        meta = arch_map.get(str(draft_ctx.get("measurement_id") or ""))
                        if meta:
                            rec = _load_archive_record(meta["archive_id"])
                            if rec and isinstance(rec.get("state"), dict):
                                snapshot_ctx = _snapshot_from_state(
                                    rec["state"],
                                    label=f"草稿关联存档 ({meta['archive_id']})",
                                )
                        if snapshot_ctx is None and isinstance(measurement, dict):
                            metrics = measurement.get("metrics") or {}
                            if metrics.get("delta_t_c") is None and metrics.get("estimated_delta_t_c") is not None:
                                snapshot_ctx = _snapshot_from_measurement(measurement, label=f"草稿 {draft_ctx.get('title') or ''}")
            if snapshot_ctx is None and draft_ctx is None and measurement is None:
                try:
                    st = ENGINE.state()
                    if st.get("running") or st.get("wound") or st.get("delta") is not None or st.get("frame_max") is not None:
                        snapshot_ctx = _snapshot_from_state(st)
                except Exception:
                    snapshot_ctx = None
            res = assistant_mod.chat_reply(
                question=question,
                measurement=measurement,
                history=history,
                draft=draft_ctx,
                snapshot=snapshot_ctx,
            )
            self._json(res)
        else:
            self.send_error(404)

    def _body(self) -> dict:
        raw_len = self.headers.get("Content-Length", "0").strip()
        try:
            length = int(raw_len)
        except ValueError as exc:
            raise ValueError("Content-Length 无效") from exc
        if length < 0:
            raise ValueError("Content-Length 不能为负")
        if length > MAX_BODY_BYTES:
            raise _PayloadTooLarge("请求体超过 1 MB 限制")
        raw = self.rfile.read(length) if length else b"{}"
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("请求体必须是 JSON 对象")
        return data

    def _bytes(self, data: bytes, content_type: str, cache: str = "no-cache", extra_headers: dict | None = None) -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", cache)
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, OSError):
            return

    def _handle_draft_photo(self, body: dict) -> None:
        draft_id = str(body.get("draft_id") or "").strip()
        if not draft_id:
            self._json({"ok": False, "error": {"code": "draft_not_found", "message": "缺少 draft_id"}}, 400)
            return
        raw_b64 = str(body.get("image_base64") or "").strip()
        if raw_b64:
            if "," in raw_b64 and raw_b64.startswith("data:"):
                raw_b64 = raw_b64.split(",", 1)[1]
            try:
                raw_bytes = base64.b64decode(raw_b64, validate=True)
            except Exception:
                self._json({"ok": False, "error": {"code": "invalid_photo", "message": "图片 Base64 格式无效"}}, 400)
                return
            self._json(clinic_mod.draft_attach_photo(draft_id, raw_bytes, source="upload"))
            return

        cam_idx = body.get("camera_index")
        if cam_idx is not None:
            try:
                idx = int(cam_idx)
            except (TypeError, ValueError):
                self._json({"ok": False, "error": {"code": "invalid_camera", "message": "摄像头编号无效"}}, 400)
                return
            st = ENGINE.state()
            if st.get("running") and st.get("source") == f"cam:{idx}":
                self._json(
                    {
                        "ok": False,
                        "error": {
                            "code": "camera_in_use",
                            "message": f"摄像头 cam:{idx} 正被热像流占用，请选择另一路可见光摄像头或直接上传照片。",
                        },
                    },
                    409,
                )
                return
            frame_bytes = eng_mod.grab_single_camera_jpeg(idx)
            if not frame_bytes:
                self._json(
                    {
                        "ok": False,
                        "error": {"code": "camera_grab_failed", "message": f"未能从 cam:{idx} 抓拍到可见光画面"},
                    },
                    502,
                )
                return
            self._json(clinic_mod.draft_attach_photo(draft_id, frame_bytes, source=f"camera:{idx}"))
            return

        self._json({"ok": False, "error": {"code": "missing_photo", "message": "请上传图片文件或指定可见光摄像头"}}, 400)

    def _probe(self) -> None:
        st = ENGINE.state()
        if st.get("running") and str(st.get("source") or "").startswith("cam:"):
            # 摄像头正在采集中时不抢占句柄，仅查询 DirectShow 格式列表并返回当前后端状态
            devices = list_cameras()
            dshow_options = [
                {
                    "id": dev["id"],
                    "label": dev["label"],
                    "options": probe_ffmpeg_dshow_options(dev.get("dshow") or dev["label"]),
                }
                for dev in devices
                if dev.get("backend") == "dshow"
            ]
            self._json(
                {
                    "ok": True,
                    "busy": True,
                    "devices": devices,
                    "dshow_options": dshow_options,
                    "opencv_probes": [],
                    "has_16bit_candidate": bool(st.get("has_temperature")),
                    "summary": f"当前正在采集（{st.get('capture_backend') or st.get('source_label')}），已返回 DirectShow 编码列表；如需 OpenCV 16bit 位深探测请先点“停止”。",
                }
            )
            return
        self._json(probe_devices(frames=4))

    def _csv_export(self) -> None:
        v2 = eng_mod.RECORD_PATH.with_name("records_v2.csv")
        target = v2 if v2.exists() else eng_mod.RECORD_PATH
        if target.exists():
            data = target.read_bytes()
        else:
            data = ("\ufeff" + ",".join(eng_mod.RECORD_HEADERS) + "\r\n").encode("utf-8")
        self._bytes(
            data,
            "text/csv; charset=utf-8",
            cache="no-store",
            extra_headers={"Content-Disposition": 'attachment; filename="chuangkou_records.csv"'},
        )

    def _file(self, path: Path, content_type: str) -> None:
        self._bytes(path.read_bytes(), content_type, cache="no-cache")

    def _json(self, payload: dict, status: int = 200) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, OSError):
            return

    def _stream(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "multipart/x-mixed-replace; boundary=frame")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()
        last = -1
        try:
            while not _STOP_EVENT.is_set():
                jpeg, seq = ENGINE.wait_jpeg(last, 0.25)
                if _STOP_EVENT.is_set():
                    return
                if seq == last or not jpeg:
                    continue
                last = seq
                header = (
                    b"--frame\r\nContent-Type: image/jpeg\r\nContent-Length: "
                    + str(len(jpeg)).encode("ascii")
                    + b"\r\n\r\n"
                )
                self.wfile.write(header)
                self.wfile.write(jpeg)
                self.wfile.write(b"\r\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, OSError):
            return


def main(argv: list[str] | None = None) -> None:
    _configure_stdio()
    parser = argparse.ArgumentParser(description="创口红外温差初筛与临床档案工作站")
    parser.add_argument("--port", type=int, default=int(os.environ.get("CHUANGKOU_PORT", "8765")))
    parser.add_argument("--open-browser", action="store_true", help="监听就绪后自动打开默认浏览器")
    args = parser.parse_args(argv)

    _STOP_EVENT.clear()
    devices = list_cameras()
    thermal = next(
        (item["id"] for item in devices if any(k in item["label"].upper() for k in ("UVC", "HIK", "THERMAL"))),
        None,
    )
    if thermal:
        ENGINE.start(thermal)
    port = int(args.port)
    server = _Server(("127.0.0.1", port), Handler)
    url = f"http://127.0.0.1:{port}"
    print(f"创口温差初筛  {url}", flush=True)
    if args.open_browser:
        threading.Thread(target=lambda: webbrowser.open(url), daemon=True).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        _STOP_EVENT.set()
        ENGINE.stop()
        server.shutdown()
    finally:
        _STOP_EVENT.set()
        server.server_close()


if __name__ == "__main__":
    main()
