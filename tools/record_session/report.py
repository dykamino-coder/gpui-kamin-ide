"""Use recorded action/draw/frame joins; temporal bursts never claim causality."""

from bisect import bisect_left, bisect_right
from collections import Counter
import json

from .read import number
from .timing import frame_cost
from .identity import boundaries


def work_ms(frame):
    return frame["work_lower_bound_ms"]


def slow_ms(frame):
    start = frame.get("phases_from_t")
    root_span = frame["t"] - start if number(start) else 0
    return max(work_ms(frame), frame.get("dirty_to_present_ms") or 0, root_span)


def target(action):
    element = action.get("target") or action.get("in")
    if element:
        return {"element": element, "source": "recorded"}
    if action.get("viewport") is not None:
        return {"element": "window viewport", "source": "window action"}
    return {"element": None, "source": "not recorded"}


def build_summary(session):
    rows = session["rows"]
    rebuilds = {r["draw"]: r for r in rows if r["kind"] == "rebuild"}
    complete = session.get("evidence_status") == "complete"
    def frame_start_ns(frame):
        return int(frame["draw_start_id"]) if "draw_start_id" in frame else round(frame.get("draw_start_t", frame["t"]) * 1_000_000)

    frames = sorted((r for r in rows if r["kind"] == "frame"), key=frame_start_ns)
    frames = [{**f, **frame_cost(f, rebuilds)} for f in frames]
    loads = sorted((r for r in rows if r["kind"] == "load"), key=lambda r: r["t"])
    actions = sorted((r for r in rows if r["kind"] == "action"), key=lambda r: r["t"])
    load_times = [r["t"] for r in loads]
    frame_ns = [frame_start_ns(r) for r in frames]

    def reasons(frame):
        return [{"draw": draw, "code": "REBUILD_REASON" if rebuilds.get(draw, {}).get("cause") else "NO_REBUILD_REASON",
                 "cause": rebuilds.get(draw, {}).get("cause"),
                 "miss": rebuilds.get(draw, {}).get("miss"),
                 "top": rebuilds.get(draw, {}).get("top")}
                for draw in frame.get("draws", [])] or [{"code": "NO_REBUILD_REASON"}]

    def frame_info(frame):
        return {**frame, "slow_ms": slow_ms(frame),
                "why": reasons(frame)}

    def before(t):
        index = bisect_right(load_times, t) - 1
        return loads[index] if index >= 0 else None

    def after(t):
        index = bisect_left(load_times, t)
        # With interval metadata, CPU must be entirely on the requested side.
        candidates = [r for r in loads[index:]
                      if not number(r.get("cpu_from_t")) or r["cpu_from_t"] >= t]
        return next((r for r in candidates if number(r.get("cpu_core_pct"))),
                    candidates[0] if candidates else None)

    result = []
    def gap_overlaps(gap, start, until):
        lower = int(gap["from_ns"]) if gap.get("from_ns") is not None else round(gap["from_t"] * 1_000_000) if gap["from_t"] is not None else None
        upper = int(gap["until_ns"]) if gap.get("until_ns") is not None else round(gap["until_t"] * 1_000_000) if gap["until_t"] is not None else None
        return (lower is None or until is None or lower < until) and (upper is None or upper >= start)

    for action, (start_ns, until_ns) in zip(actions, boundaries(actions)):
        start = start_ns / 1_000_000
        until = until_ns / 1_000_000 if until_ns is not None else float("inf")
        interval_complete = action["origin"]["kind"] != "unknown" and not any(
            gap_overlaps(g, start_ns, until_ns) for g in session.get("evidence_gaps", []))
        # Frames whose draw starts in this dispatch burst; shared dispatches
        # intentionally have the same burst. No time-only response inference.
        burst = frames[bisect_left(frame_ns, start_ns):bisect_left(frame_ns, until_ns) if until_ns is not None else len(frames)]
        response = action.get("response")
        worst = max(burst, key=work_ms, default=None)
        confirmed = response and response.get("presentation_status") == "confirmed"
        status = ("bounded" if number(until) else "open") if interval_complete else "uncertain_evidence_gap"
        result.append({"action": action, "target": target(action),
                       "first_response_ms": response.get("total_ms") if confirmed else None,
                       "render_return_proxy_ms": response.get("total_ms") if response and not confirmed else None,
                       "presentation_status": "confirmed" if confirmed else "unconfirmed_render_return",
                       "series_status": status, "observed_series_from_t": start,
                       "series_from_ns": str(start_ns), "series_until_ns": str(until_ns) if until_ns is not None else None,
                       "observed_series_until_t": until if number(until) else None,
                       "series_from_t": start if interval_complete else None,
                       "series_until_t": until if interval_complete and number(until) else None,
                       "series_frames": len(burst) if interval_complete else None,
                       "observed_series_frames": len(burst),
                       "worst_frame": frame_info(worst) if worst and interval_complete else None,
                       "observed_worst_frame": frame_info(worst) if worst else None,
                       "load_before": before(start),
                       "memory_after": loads[bisect_left(load_times, until)] if interval_complete and number(until) and bisect_left(load_times, until) < len(loads) else None,
                       "load_after": after(until) if interval_complete and number(until) else None})
    return {"files": session["files"], "header": session["header"],
            "evidence_status": session.get("evidence_status", "incomplete"),
            "completeness": session.get("completeness", "complete" if complete else "lost"),
            "counts_status": "exact" if complete else "surviving_evidence_only",
            "dispatches": len({a["dispatch_id"] for a in actions if a.get("dispatch_id") is not None}),
            "actions_in_dispatch": sum(a["origin"]["kind"] == "dispatch" for a in actions),
            "actions_without_dispatch": sum(a["origin"]["kind"] == "autonomous" for a in actions),
            "actions_unknown_origin": sum(a["origin"]["kind"] == "unknown" for a in actions),
            "evidence_gaps": session.get("evidence_gaps", []),
            "unpaired_submissions": [r for r in rows if r["kind"] in ("present_without_draw", "repeat_present")],
            "slow_unpaired_submissions": [{**r, "why": [{"code": "DRAW_TIMING_UNAVAILABLE"}]}
                                          for r in rows if r["kind"] in ("present_without_draw", "repeat_present") and r.get("present_ms", 0) > 100],
            "repeat_submissions": [],
            "slow_repeat_submissions": [],
            "warnings": session["warnings"], "actions": result, "frames": len(frames),
            "slow_frames": [frame_info(f) for f in frames if slow_ms(f) > 100]}


def compact(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def fmt(value):
    return f"{value:.3f}" if number(value) else "unknown"


def load_text(load):
    if load is None:
        return "unknown (no sample on this side)"
    memory = lambda key: fmt(load[key] / 2**20) if number(load.get(key)) else "unknown"
    return (f"t={fmt(load['t'])} ms CPU={fmt(load.get('cpu_core_pct'))}% of one core "
            f"CPU_interval=[{fmt(load.get('cpu_from_t'))}, {fmt(load.get('cpu_until_t'))}] ms "
            f"private={memory('private_bytes')} MiB working={memory('working_bytes')} MiB")


def frame_text(frame):
    if frame is None:
        return "unknown (no frame in temporal series)"
    return (f"t={fmt(frame['t'])} work_lower_bound={fmt(frame['work_lower_bound_ms'])} ms "
            f"span_union={fmt(frame['span_union_ms'])} ms ({frame['cost_status']}) "
            f"dirty->present={fmt(frame.get('dirty_to_present_ms'))} ms "
            f"draw={fmt(frame.get('draw_ms'))} present={fmt(frame.get('present_ms'))} ms "
            f"phases_from_t={fmt(frame.get('phases_from_t'))} "
            f"phases_ms={compact(frame.get('phases_ms'))} "
            f"why={compact(frame['why'])} invalidated_by={compact(frame.get('invalidated_by'))}")


def summarize(session, as_json=False):
    summary = build_summary(session)
    if as_json:
        return json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False)
    counts = Counter(a["action"]["action"] for a in summary["actions"])
    lines = [f"SESSION {', '.join(summary['files'])}",
             f"header={compact(summary['header'])}",
             f"{len(summary['actions'])} actions {dict(sorted(counts.items()))}; {summary['frames']} frames",
             f"Evidence={summary['evidence_status']}; completeness={summary['completeness']}; counts={summary['counts_status']}; physical dispatches={summary['dispatches']}",
             f"Actions: within dispatch={summary['actions_in_dispatch']}; confirmed autonomous={summary['actions_without_dispatch']}; unknown origin={summary['actions_unknown_origin']}",
             "Times are session milliseconds. Render-return proxy is NOT confirmed presentation (renderer success unknown).",
             "Series: frame draws until the next distinct dispatch or autonomous action; temporal, not causal.",
             "Worst: strongest busy-work lower bound including nonoverlapping tails; span union includes root gaps.",
             "CPU/memory: nearest load samples outside the series; CPU is a sampled interval average."]
    lines.extend(f"WARNING {warning}" for warning in summary["warnings"])
    for item in summary["actions"]:
        a = item["action"]
        response = a.get("response")
        response_text = f"proxy={fmt(item['render_return_proxy_ms'])} ms; confirmed={fmt(item['first_response_ms'])}" if response else f"none: {a.get('no_response', 'not recorded')}"
        lines.extend([
            f"ACTION seq={a.get('seq')} t={fmt(a['t'])} {a['action']} target={compact(item['target'])}",
            f"  details={compact({k: v for k, v in a.items() if k in ('origin', 'dispatch_id', 'key', 'delta', 'at', 'viewport', 'window', 'out')})}",
            f"  first_response={response_text} response={compact(response)}",
            f"  series=[{fmt(item['series_from_t'])}, {fmt(item['series_until_t'])}) frames={item['series_frames']} status={item['series_status']} observed_frames={item['observed_series_frames']}",
            f"  worst {frame_text(item['worst_frame'])}",
            f"  before {load_text(item['load_before'])}",
            f"  after  {load_text(item['load_after'])}",
            f"  nearest memory after {load_text(item['memory_after'])}",
        ])
    lines.append(f"FRAMES OVER 100 ms: {len(summary['slow_frames'])} (work, dirty->present, or root-attempt span)")
    lines.extend(f"  slow={fmt(f['slow_ms'])} ms {frame_text(f)}" for f in summary["slow_frames"])
    lines.append(f"REPEAT SUBMISSIONS: {len(summary['repeat_submissions'])}; over 100 ms: {len(summary['slow_repeat_submissions'])}")
    lines.extend(f"  {compact(r)}" for r in summary["slow_repeat_submissions"])
    lines.append(f"SUBMISSIONS WITHOUT DRAW TIMING: {len(summary['unpaired_submissions'])}; over 100 ms: {len(summary['slow_unpaired_submissions'])}")
    lines.extend(f"  {compact(r)}" for r in summary["slow_unpaired_submissions"])
    return "\n".join(lines)
