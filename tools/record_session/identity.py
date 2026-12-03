"""Series boundaries require producer provenance, never action names."""

import re
from decimal import Decimal, ROUND_CEILING, ROUND_FLOOR


def rounding_interval(t):
    """Producer row times are milliseconds rounded to three decimal places."""
    center = Decimal(str(t)) * 1_000_000
    return (int((center - 500).to_integral_value(rounding=ROUND_FLOOR)),
            int((center + 500).to_integral_value(rounding=ROUND_CEILING)))


def exact_time(value, t):
    # Bound the string before int(): corrupt files can exceed Python's digit limit.
    if not nanoseconds(value) or len(value) > 21:
        return False
    timestamp = int(value)
    observed = Decimal(str(t))
    # Check the original decimal's microsecond grid without context rounding.
    digits = observed.as_tuple()
    extra = max(0, -digits.exponent - 3)
    if extra and any(digits.digits[-extra:]):
        return False
    micros = (abs(timestamp) + 500) // 1000 * (-1 if timestamp < 0 else 1)
    emitted = Decimal(micros).scaleb(-3)
    # Millisecond f64 spacing exceeds the microsecond grid at 2**43 ms.
    # Beyond that display precision, only at_ns owns time.
    # Admission derives the row time below; no float round trip is authoritative.
    return abs(micros) >= (2**43) * 1000 or emitted == observed


def nanoseconds(value):
    return (isinstance(value, str) and len(value) <= 21
            and re.fullmatch(r"-?[0-9]+", value) is not None
            and abs(int(value)) <= 2**64 - 1)


def admit_origin(row, version):
    origin = row.get("origin")
    dispatch = row.get("dispatch_id")
    if version == 2 and dispatch is not None:
        origin = {"kind": "dispatch", "id": dispatch}
    if isinstance(origin, dict):
        if origin.get("kind") == "dispatch":
            identity = origin.get("id")
            if nanoseconds(identity) and identity == dispatch:
                row["origin"] = {"kind": "dispatch", "id": identity}
                return True
        elif origin.get("kind") == "autonomous" and version >= 3:
            if isinstance(origin.get("source"), str) and origin["source"] and dispatch is None:
                timestamp = origin.get("at_ns")
                if exact_time(timestamp, row["t"]):
                    ns = int(timestamp)
                    micros = (abs(ns) + 500) // 1000 * (-1 if ns < 0 else 1)
                    row["t"] = Decimal(micros).scaleb(-3)
                    row["origin"] = {"kind": "autonomous", "source": origin["source"], "at_ns": timestamp}
                    return True
    row["origin"] = {"kind": "unknown"}
    row["dispatch_id"] = None
    return False

def boundaries(actions):
    def identity(index, action):
        origin = action["origin"]
        if origin["kind"] == "dispatch":
            return ("dispatch", int(origin["id"])), int(origin["id"])
        start = int(origin["at_ns"]) if origin.get("at_ns") is not None else round(action["t"] * 1_000_000)
        return (("action", index) if origin["kind"] == "autonomous" else None), start

    identities = [identity(i, a) for i, a in enumerate(actions)]
    # Unknown provenance cannot invent an independent boundary.
    ordered = sorted({key: ns for key, ns in identities if key is not None}.items(), key=lambda item: (item[1], item[0]))
    successor = {key: ordered[i + 1][1] if i + 1 < len(ordered) else None
                 for i, (key, _) in enumerate(ordered)}
    return [(ns, successor[key] if key is not None else next((t for _, t in ordered if t > ns), None))
            for key, ns in identities]
