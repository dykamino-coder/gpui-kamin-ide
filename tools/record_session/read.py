"""Load surviving rotation parts and preserve explicit evidence gaps."""

import json
import math
from pathlib import Path
import re


def number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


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
    rows, warnings = [], []
    header = None
    previous_seq = 0
    if files[0][0] > 0:
        warnings.append("Earlier rotation parts are absent; this summary covers surviving evidence only.")
    for part, file in files:
        with file.open(encoding="utf-8") as source:
            first = True
            for line_number, line in enumerate(source, 1):
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except json.JSONDecodeError as error:
                    if not line.endswith("\n"):
                        warnings.append(f"{file.name}:{line_number}: incomplete final JSON line omitted")
                        continue
                    raise ValueError(f"{file.name}:{line_number}: invalid JSON") from error
                if not isinstance(row, dict) or not isinstance(row.get("kind"), str):
                    raise ValueError(f"{file.name}:{line_number}: expected an object with kind")
                if first:
                    first = False
                    if row["kind"] != "header" or row.get("format") != 2:
                        raise ValueError(f"{file.name}: expected a format 2 header")
                    if header is not None and row != header:
                        raise ValueError(f"{file.name}: header differs between session parts")
                    header = row
                    continue
                if "t" in row and not number(row["t"]):
                    raise ValueError(f"{file.name}:{line_number}: non-finite or invalid t")
                if row["kind"] in ("action", "frame", "rebuild", "load") and "t" not in row:
                    raise ValueError(f"{file.name}:{line_number}: missing t")
                seq = row.get("seq")
                if seq is not None:
                    if not isinstance(seq, int) or isinstance(seq, bool) or seq <= previous_seq:
                        raise ValueError(f"{file.name}:{line_number}: non-increasing seq")
                    if seq != previous_seq + 1:
                        warnings.append(f"Missing sender seq {previous_seq + 1}..{seq - 1}")
                    previous_seq = seq
                if row["kind"] in ("cut", "queue_dropped", "skipped"):
                    warnings.append(json.dumps(row, ensure_ascii=False, sort_keys=True))
                rows.append(row)
            if first:
                raise ValueError(f"{file.name}: empty session part {part}")
    if not any(row["kind"] == "end" for row in rows):
        warnings.append("NO end line: session may still be recording or was interrupted.")
    else:
        end = next(row for row in reversed(rows) if row["kind"] == "end")
        for key in ("dropped_lines", "queue_dropped", "failed_lines"):
            if end.get(key, 0):
                warnings.append(f"end.{key}={end[key]}")
    return {"header": header, "files": [file.name for _, file in files], "rows": rows,
            "warnings": warnings}
