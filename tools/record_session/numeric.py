"""Validate numeric domains before any reader arithmetic, including nested data."""

import math
from decimal import Decimal

from .identity import nanoseconds

MAX_INTEGER = 2**64 - 1
MAX_TIME_MS = Decimal(MAX_INTEGER) / 1_000_000
NUMERIC_FIELDS = frozenset((
    "t", "seq", "format", "part", "draw", "last_seq", "lines", "bytes", "actions",
    "frames", "queue_dropped", "failed_lines", "lost_entries", "draws_past_bound",
    "layout_calls", "logical_cores", "refresh_hz", "scale", "node",
    "candidates", "linked", "dispatches", "inputs", "ticks", "draw_shared_by",
    "draw_candidates", "draw_dispatches", "x", "y", "dropped_lines", "dropped_bytes", "nodes",
))
NUMERIC_GROUPS = frozenset(("phases_ms", "nodes", "draws", "at", "delta", "bounds",
                            "css", "page_viewport"))
NULLABLE = frozenset(("os_t", "phases_from_t", "dirty_to_present_ms", "input_delay_ms",
                      "handling_ms", "cpu_core_pct", "cpu_machine_pct", "cpu_from_t",
                      "cpu_until_t", "refresh_hz", "from_t", "until_t", "private_bytes",
                      "working_bytes", "memory_bytes", "os_event_clock_step_ms"))


def number(value):
    # Compare integers before isfinite: converting an enormous int can overflow.
    return (isinstance(value, (int, float, Decimal)) and not isinstance(value, bool)
            and (value.is_finite() if isinstance(value, Decimal) else
                 -MAX_INTEGER <= value <= MAX_INTEGER and math.isfinite(value))
            and -MAX_INTEGER <= value <= MAX_INTEGER)


def invalid_numeric(value, path=()):
    """Return the first invalid field. Times/coordinates may precede the origin."""
    # Provenance is admitted separately so a damaged identity retains its action.
    if path[:1] == ("origin",) or path == ("dispatch_id",):
        return None
    key = next((p for p in reversed(path) if isinstance(p, str)), "")
    if key in ("from_ns", "until_ns", "draw_start_id") and value is not None:
        return None if nanoseconds(value) else ".".join(map(str, path))
    group = key in NUMERIC_GROUPS and isinstance(path[-1], str) if path else False
    # A group's shape is part of the schema; its leaves are numeric scalars.
    group = group and (key != "nodes" or path == ("nodes",))
    group = group or (len(path) == 2 and path[0] == "delta" and key in ("px", "lines"))
    scalar = (key in NUMERIC_FIELDS or key.endswith(("_t", "_ms", "_bytes", "_pct"))
              or any(p in NUMERIC_GROUPS for p in path[:-1])) and not group
    if group:
        expected = dict if key in ("phases_ms", "nodes", "delta") else list
        if value is None and key == "phases_ms":
            return None
        if not isinstance(value, expected):
            return ".".join(map(str, path))
    if scalar and not (value is None and key in NULLABLE) and not number(value):
        return ".".join(map(str, path))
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
    elif isinstance(value, (int, float, Decimal)) and not isinstance(value, bool):
        time = key == "t" or key.endswith("_t")
        signed = time or any(p in ("at", "delta", "bounds", "x", "y") for p in path)
        if (not number(value) or (time and abs(value) > MAX_TIME_MS)
                or (not signed and value < 0)
                or (key == "seq" and (not isinstance(value, int) or value == 0))):
            return ".".join(map(str, path))
    return None


def native_numbers(value):
    """Only after admission, make validated decimals usable by report arithmetic."""
    if isinstance(value, Decimal):
        return float(value)
    if isinstance(value, dict):
        return {k: native_numbers(v) for k, v in value.items()}
    if isinstance(value, list):
        return [native_numbers(v) for v in value]
    return value
