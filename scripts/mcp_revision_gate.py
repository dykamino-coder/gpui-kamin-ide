"""MCP protocol revisions: one declared list, no literal elsewhere.

The revisions both MCP sides speak are declared once, in
extensions/claude-bridge/packages/contracts/mcp-revisions.ts. A production
source that writes a revision as a string literal, or a date literal on a line
about a protocol version, bypasses that list: it is reported, and CI fails.

    python scripts/mcp_revision_gate.py [--head REV]
"""

import argparse
from pathlib import Path
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bridge_wire_gate import REPO, sources  # noqa: E402

DECLARATION = "packages/contracts/mcp-revisions.ts"
DATE = re.compile(r"""(['"`])(\d{4}-\d{2}-\d{2})\1""")
ABOUT_VERSION = re.compile(r"(?i)protocol.?version|supportedVersions|revision")
COMMENT = re.compile(r"^\s*(?://|\*|/\*)")


def declared(revision, repo=REPO):
    path = f"{revision}:extensions/claude-bridge/{DECLARATION}"
    shown = subprocess.run(["git", "-C", str(repo), "show", path], capture_output=True)
    # A tree without the declaration (a fixture repository) declares nothing.
    text = shown.stdout.decode() if shown.returncode == 0 else ""
    return {match.group(2) for match in DATE.finditer(text)}


def revision_literals(head, repo=REPO):
    """Convention rows: a revision literal outside the declaration."""
    known = declared(head, repo)
    for path, text in sources(head, repo):
        if path == DECLARATION:
            continue
        for number, line in enumerate(text.splitlines(), 1):
            if COMMENT.match(line):
                continue
            for match in DATE.finditer(line):
                value = match.group(2)
                if value in known:
                    yield ("mcp: protocol revision literal outside contracts/mcp-revisions.ts", f"{path}:{number}", value)
                elif ABOUT_VERSION.search(line):
                    yield ("mcp: protocol revision not declared in contracts/mcp-revisions.ts", f"{path}:{number}", value)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--head", default="HEAD")
    args = parser.parse_args()
    rows = list(revision_literals(args.head))
    for name, where, value in rows:
        print(f"RULE {name}: {where}: {value}")
    print(f"MCP revision literals={len(rows)}")
    return 1 if rows else 0


if __name__ == "__main__":
    sys.exit(main())