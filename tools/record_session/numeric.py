"""Validate numeric domains before any reader arithmetic, including nested data."""

import math

from .identity import nanoseconds

MAX_INTEGER = 2**64 - 1
MAX_TIME_MS = MAX_INTEGER / 1_000_000
NUMERIC_FIELDS = frozenset((
    "t", "seq", "format", "part", "draw", "last_seq", "lines", "bytes", "actions",
    "frames", "queue_dropped", "failed_lines", "lost_entries", "draws_past_bound",
    "layout_calls", "logical_cores", "refresh_hz", "scale", "node",
    "out", "candidates", "linked", "dispatches", "x", "y",
))
NUMERIC_GROUPS = frozenset(("phases_ms", "nodes", "draws", "at", "delta", "bounds",
                            "css", "page_viewport"))


def number(value):
    # Compare integers before isfinite: converting an enormous int can overflow.
    return (isinstance(value, (int, float)) and not isinstance(value, bool)
            and -MAX_INTEGER <= value <= MAX_INTEGER and math.isfinite(value))


def invalid_numeric(value, path=()):
    """Return the first invalid field. Times/coordinates may precede the origin."""
    # Provenance is admitted separately so a damaged identity retains its action.
    if path[:1] == ("origin",) or path == ("dispatch_id",):
        return None
    key = next((p for p in reversed(path) if isinstance(p, str)), "")
    if key in ("from_ns", "until_ns", "draw_start_id") and value is not None:
        return None if nanoseconds(value) else ".".join(map(str, path))
    if isinstance(value, dict):
        for key, child in value.items():
            error = invalid_numeric(child, (*path, key))
            if error:
                return error
    elif isinstance(value, list):
        for index, child in enumerate(value):
            error = invalid_numeric(child, (*path, index))
            if error:
                return error
    elif value is not None and (key in NUMERIC_FIELDS or key.endswith(("_t", "_ms", "_bytes", "_pct"))
                                or any(p in NUMERIC_GROUPS for p in path)) and not number(value):
        return ".".join(map(str, path))
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        time = key == "t" or key.endswith("_t")
        signed = time or any(p in ("at", "delta", "bounds", "x", "y") for p in path)
        if (not number(value) or (time and abs(value) > MAX_TIME_MS)
                or (not signed and value < 0)
                or (key == "seq" and (not isinstance(value, int) or value == 0))):
            return ".".join(map(str, path))
    return None
