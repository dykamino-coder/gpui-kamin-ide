"""Use recorded action/draw/frame joins; temporal bursts never claim causality."""

from bisect import bisect_left, bisect_right
from collections import Counter
import json

from .read import number


def work_ms(frame):
    phases = frame.get("phases_ms") or {}
    # Root phases may start before Window::draw. Do not add the overlapping draw.
    phases_ms = sum(value for value in phases.values() if number(value))
    return max(phases_ms, frame.get("draw_ms") or 0) + (frame.get("present_ms") or 0)


def slow_ms(frame):
    start = frame.get("phases_from_t")
    root_span = frame["t"] - start if number(start) else 0
    return max(work_ms(frame), frame.get("dirty_to_present_ms") or 0, root_span)


def target(action):
    element = action.get("target") or action.get("in")
    if element:
        return {"element": element, "source": "recorded"}
    if action["action"] == "resize":
        return {"element": "window viewport", "source": "window action"}
    return {"element": None, "source": "not recorded"}


def build_summary(session):
    rows = session["rows"]
    frames = sorted((r for r in rows if r["kind"] == "frame"),
                    key=lambda r: r.get("draw_start_t", r["t"]))
    loads = sorted((r for r in rows if r["kind"] == "load"), key=lambda r: r["t"])
    actions = sorted((r for r in rows if r["kind"] == "action"), key=lambda r: r["t"])
    rebuilds = {r["draw"]: r for r in rows if r["kind"] == "rebuild"}
    load_times = [r["t"] for r in loads]
    frame_times = [r.get("draw_start_t", r["t"]) for r in frames]
    starts = sorted({(a.get("input") or {}).get("start_t", a["t"]) for a in actions})

    def reasons(frame):
        return [{"draw": draw, "cause": rebuilds.get(draw, {}).get("cause"),
                 "miss": rebuilds.get(draw, {}).get("miss"),
                 "top": rebuilds.get(draw, {}).get("top")}
                for draw in frame.get("draws", [])]

    def frame_info(frame):
        return {**frame, "work_ms": work_ms(frame), "slow_ms": slow_ms(frame),
                "why": reasons(frame)}

    def before(t):
        index = bisect_right(load_times, t) - 1
        return loads[index] if index >= 0 else None

    def after(t):
        index = bisect_left(load_times, t)
        return loads[index] if index < len(loads) else None

    result = []
    for action in actions:
        start = (action.get("input") or {}).get("start_t", action["t"])
        index = bisect_right(starts, start)
        until = starts[index] if index < len(starts) else float("inf")
        # Frames whose draw starts in this dispatch burst; shared dispatches
        # intentionally have the same burst. No time-only response inference.
        burst = frames[bisect_left(frame_times, start):bisect_left(frame_times, until)]
        response = action.get("response")
        worst = max(burst, key=work_ms, default=None)
        ended = max([action["t"], *(f["t"] for f in burst),
                     *([response["frame_t"]] if response else [])])
        result.append({"action": action, "target": target(action),
                       "first_response_ms": response.get("total_ms") if response else None,
                       "series_from_t": start, "series_until_t": until if number(until) else None,
                       "series_frames": len(burst),
                       "worst_frame": frame_info(worst) if worst else None,
                       "load_before": before(start), "load_after": after(ended)})
    return {"files": session["files"], "header": session["header"],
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
            f"private={memory('private_bytes')} MiB working={memory('working_bytes')} MiB")


def frame_text(frame):
    if frame is None:
        return "unknown (no frame in temporal series)"
    return (f"t={fmt(frame['t'])} work={fmt(frame['work_ms'])} ms "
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
             "Times are session milliseconds. First response uses the recorded draw join.",
             "Series: frame draws from this dispatch until the next distinct dispatch; temporal, not causal.",
             "Worst: max(sum(root phases), draw) + present; phases can begin before draw.",
             "CPU/memory: nearest load samples outside the series; CPU is a sampled interval average."]
    lines.extend(f"WARNING {warning}" for warning in summary["warnings"])
    for item in summary["actions"]:
        a = item["action"]
        response = a.get("response")
        response_text = f"{fmt(item['first_response_ms'])} ms" if response else f"none: {a.get('no_response', 'not recorded')}"
        lines.extend([
            f"ACTION seq={a.get('seq')} t={fmt(a['t'])} {a['action']} target={compact(item['target'])}",
            f"  details={compact({k: v for k, v in a.items() if k in ('key', 'delta', 'at', 'viewport', 'window', 'out')})}",
            f"  first_response={response_text} response={compact(response)}",
            f"  series=[{fmt(item['series_from_t'])}, {fmt(item['series_until_t'])}) frames={item['series_frames']}",
            f"  worst {frame_text(item['worst_frame'])}",
            f"  before {load_text(item['load_before'])}",
            f"  after  {load_text(item['load_after'])}",
        ])
    lines.append(f"FRAMES OVER 100 ms: {len(summary['slow_frames'])} (work, dirty->present, or root-attempt span)")
    lines.extend(f"  slow={fmt(f['slow_ms'])} ms {frame_text(f)}" for f in summary["slow_frames"])
    return "\n".join(lines)
