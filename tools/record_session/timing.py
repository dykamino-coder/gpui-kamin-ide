"""Interval bounds: envelope elapsed time is distinct from measured busy work."""

from .read import number


def union_ms(intervals):
    total, end = 0, float("-inf")
    for start, stop in sorted(intervals):
        total += max(0, stop - max(start, end))
        end = max(end, stop)
    return total


def frame_cost(frame, rebuilds):
    draw = frame.get("draw_ms") or 0
    present = frame.get("present_ms") or 0
    start = frame.get("draw_start_t", frame["t"] - draw - present)
    stop = frame.get("draw_end_t", start + draw)
    base = [(start, stop), (frame.get("present_start_t", frame["t"] - present), frame["t"])]
    base_ms = union_ms(base)
    roots = frame.get("root_intervals")
    if roots is None:
        roots = [{"start_t": r.get("phases_from_t"), "end_t": r["t"],
                  "phases_ms": r.get("phases_ms")}
                 for d in frame.get("draws", []) if (r := rebuilds.get(d))]
    envelopes, lower = [], base_ms
    for root in roots:
        a, b = root.get("start_t"), root.get("end_t")
        if not number(a) or not number(b) or b < a:
            continue
        envelopes.append((a, b))
        busy = sum(v for v in (root.get("phases_ms") or {}).values() if number(v))
        # Even if every possible overlapping instant was busy, this much root
        # work remains outside draw/submission. Roots may overlap each other:
        # take the strongest bound, never add their busy times blindly.
        overlap = union_ms([(max(a, s), min(b, e)) for s, e in base if max(a, s) < min(b, e)])
        lower = max(lower, base_ms + max(0, busy - overlap))
    # Legacy aggregate phase totals have no root overlap bounds. They cannot
    # establish extra work outside the measured draw/submission intervals.
    return {"work_lower_bound_ms": round(lower, 3),
            "span_union_ms": round(union_ms([*base, *envelopes]), 3) if envelopes else None,
            "cost_status": "root_envelopes_include_gaps" if envelopes else "root_bounds_unavailable"}
