#!/usr/bin/env python3
"""Summarize the test browser's F9 JSONL session without external packages."""

import argparse
from pathlib import Path
import sys

# Keep the documented `python -I tools/record-session.py` entry point usable.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from record_session.read import read_session
from record_session.report import summarize


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("recording", type=Path, help="any surviving part of a format 2 or 3 session")
    parser.add_argument("--json", action="store_true", help="emit the same summary as JSON")
    args = parser.parse_args()
    try:
        summary = read_session(args.recording)
        print(summarize(summary, as_json=args.json))
    except (OSError, ValueError) as error:
        parser.exit(2, f"record-session: {error}\n")


if __name__ == "__main__":
    main()
