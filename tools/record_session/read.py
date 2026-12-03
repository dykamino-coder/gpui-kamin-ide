"""Load surviving rotation parts and preserve explicit evidence gaps."""

import json
from decimal import Decimal, InvalidOperation
from pathlib import Path
import re

from .identity import admit_origin, rounding_interval
from .numeric import invalid_numeric, native_numbers, number


def parts(path):
    if not path.is_file():
        raise ValueError(f"recording does not exist: {path}")
    stem = re.sub(r"\.part\d+$", "", path.stem)
    pattern = re.compile(re.escape(stem) + r"(?:\.part(\d+))?\.jsonl$")
    found = []
    for sibling in path.parent.iterdir():
        match = pattern.fullmatch(sibling.name)
        if match and sibling.is_file():
            found.append((int(match[1] or 0), sibling))
    if not found:
        raise ValueError(f"expected a .jsonl recording: {path}")
    return sorted(found)


def read_session(path):
    files = parts(Path(path))
    rows, warnings, gaps = [], [], []
    header = None
    previous_seq = 0
    physical_lines = physical_bytes = 0
    ends = []
    interrupted = False
    lost = unbounded_loss = False
    if files[0][0] > 0:
        lost = unbounded_loss = True
        warnings.append("Earlier rotation parts are absent; this summary covers surviving evidence only.")
    for index, (part, file) in enumerate(files):
        if index and part != files[index - 1][0] + 1:
            lost = unbounded_loss = True
            warnings.append(f"Missing rotation parts before {file.name}")
        with file.open("rb") as source:
            first = True
            for line_number, line in enumerate(source, 1):
                raw = line
                physical_lines += 1
                physical_bytes += len(raw)
                if not raw.strip():
                    continue
                try:
                    line = raw.decode("utf-8")
                    # Preserve the source digits until numeric and identity admission.
                    row = json.loads(line, parse_float=Decimal, parse_constant=Decimal,
                                     parse_int=lambda n: int(n) if len(n) <= 128 else Decimal(n))
                except InvalidOperation:
                    warnings.append(f"{file.name}:{line_number}: invalid numeric literal; row omitted")
                    lost = unbounded_loss = True
                    continue
                except (json.JSONDecodeError, UnicodeDecodeError):
                    if not raw.endswith(b"\n"):
                        warnings.append(f"{file.name}:{line_number}: incomplete final JSON line omitted")
                        interrupted = True
                        break
                    warnings.append(f"{file.name}:{line_number}: invalid JSON; row omitted")
                    lost = unbounded_loss = True
                    continue
                if not isinstance(row, dict) or not isinstance(row.get("kind"), str):
                    warnings.append(f"{file.name}:{line_number}: expected an object with kind; row omitted")
                    lost = unbounded_loss = True
                    continue
                invalid = invalid_numeric(row)
                if "t" in row and not number(row["t"]):
                    invalid = "t"
                if invalid:
                    warnings.append(f"{file.name}:{line_number}: invalid numeric field {invalid}; row omitted")
                    lost = unbounded_loss = True
                    if not first:
                        continue
                    # Retain the supported schema and healthy metadata of a damaged header.
                    row = {"kind": "header", "format": row.get("format") if row.get("format") in (2, 3) else 3}
                if ends:
                    lost = unbounded_loss = True
                    warnings.append(f"{file.name}:{line_number}: data after terminal end")
                if first:
                    first = False
                    if row["kind"] != "header" or row.get("format") not in (2, 3):
                        raise ValueError(f"{file.name}: expected a format 2 or 3 header")
                    if header is not None and row != header:
                        raise ValueError(f"{file.name}: header differs between session parts")
                    header = row
                    continue
                seq = row.get("seq")
                if seq is not None:
                    if not isinstance(seq, int) or isinstance(seq, bool) or seq <= previous_seq:
                        warnings.append(f"{file.name}:{line_number}: non-increasing seq; row omitted")
                        lost = unbounded_loss = True
                        continue
                    if seq != previous_seq + 1:
                        lost = unbounded_loss = True
                        warnings.append(f"Missing sender seq {previous_seq + 1}..{seq - 1}")
                    previous_seq = seq
                if row["kind"] == "action" and not admit_origin(row, header["format"]):
                    warnings.append(f"{file.name}:{line_number}: action origin is unproven; "
                                    "valid dispatch identity or autonomous source/at_ns unavailable")
                    lower, upper = rounding_interval(row["t"])
                    gaps.append({"from_t": row["t"], "until_t": row["t"],
                                 "from_ns": str(lower), "until_ns": str(upper),
                                 "reason": "unknown action origin"})
                row = native_numbers(row)
                if (row["kind"] == "queue_dropped" or
                    row["kind"] == "skipped" and (row.get("lost_entries", 0) > 0 or row.get("draws_past_bound", 0) > 0) or
                    row["kind"] == "cut" and (row.get("dropped_lines", 0) > 0 or row.get("dropped_bytes", 0) > 0)):
                    lost = True
                    warnings.append(json.dumps(row, ensure_ascii=False, sort_keys=True))
                    gaps.append({"from_t": row.get("from_t"), "until_t": row.get("t"),
                                 "from_ns": row.get("from_ns"),
                                 "until_ns": row.get("until_ns"),
                                 "reason": row["kind"]})
                rows.append(row)
                if row["kind"] == "end":
                    ends.append(row)
                    expected = {"part": part,
                                "lines": physical_lines - 1 + row.get("dropped_lines", 0),
                                "bytes": physical_bytes - len(raw)}
                    if files[0][0] == 0 and not row.get("dropped_lines", 0):
                        expected["actions"] = sum(r["kind"] == "action" for r in rows)
                        if "frames" in row:
                            expected["frames"] = sum(r["kind"] == "frame" for r in rows)
                    if "last_seq" in row:
                        expected["last_seq"] = previous_seq
                    for key, value in expected.items():
                        if row.get(key) != value:
                            lost = unbounded_loss = True
                            warnings.append(f"end.{key}: recorded={row.get(key)!r}, observed={value}")
            if first:
                interrupted = True
                warnings.append(f"{file.name}: empty session part {part}; interrupted rotation")
    if not ends:
        interrupted = True
        warnings.append("NO end line: session may still be recording or was interrupted.")
    else:
        if len(ends) != 1:
            lost = unbounded_loss = True
            warnings.append(f"Expected one terminal end, found {len(ends)}")
        end = ends[-1]
        for key in ("dropped_lines", "queue_dropped", "failed_lines"):
            if end.get(key, 0):
                lost = unbounded_loss = True
                warnings.append(f"end.{key}={end[key]}")
    # Storage corruption without a trustworthy time bound must remain conservative.
    # A torn tail only invalidates intervals still open at the surviving frontier.
    if unbounded_loss:
        gaps.append({"from_t": None, "until_t": None, "reason": "unbounded storage loss"})
    if interrupted:
        checkpoints = [r for r in rows if r["kind"] == "checkpoint"]
        frontier = max(checkpoints, key=lambda r: int(r["from_ns"]) if r.get("from_ns") is not None
                       else round(r["t"] * 1_000_000), default={})
        gaps.append({"from_t": frontier.get("t"), "from_ns": frontier.get("from_ns"),
                     "until_t": None, "reason": "interrupted tail"})
    return {"header": native_numbers(header), "files": [file.name for _, file in files], "rows": rows,
            "evidence_gaps": native_numbers(gaps),
            "warnings": warnings, "completeness": "lost" if lost else "interrupted" if interrupted else "complete",
            "evidence_status": "incomplete" if warnings else "complete"}
