"""Bridge message channels: no raw send or frame parse outside a channel module.

Every channel has one typed sender and one validating reader (docs: the WIRE
table of the channel work). A raw socket send, `webContents.send`, a page
`postMessage`, a `fetch`, or a `JSON.parse` of a received frame anywhere else
is a bypass. The existing bypasses are listed in the baseline, per file and
kind; a file may not gain one, the baseline may not grow against the base, and
an entry above the current count must be lowered (the list only shrinks).

    python scripts/bridge_wire_gate.py [--head REV] --write   # rewrite the baseline from REV
"""

import argparse
import json
from pathlib import Path
import re
import subprocess


REPO = Path(__file__).resolve().parents[1]
ROOT = "extensions/claude-bridge/"
BASELINE = "scripts/ci/bridge-wire.baseline.json"

TEST = re.compile(
    r"(\.(test|spec|test-support|test-double)\.|/(test|tests|__tests__|__mocks__|fixtures|test-support"
    r"|acceptance|e2e|bench|dist|node_modules|examples|scripts)/|\.d\.ts$)")

BROWSER_CLIENT = r"(?:packages/)?browser-client/src/"
CLIENT_SIDE = rf"^(?:packages/(?:client|host)/|extension/src/|webview/src/|{BROWSER_CLIENT}|workspace/src/|server/src/ui/)"
MESSAGE_LISTENER = re.compile(r"""\.on\(\s*['"]message['"]|\.onmessage\s*=|addEventListener\(\s*['"]message['"]""")
FRAME_FILES = re.compile(
    r"^(?:server/src/core/server/(?:ws|terminal)\.ts"
    r"|packages/client/node/[^/]+\.ts)$")

# kind -> (pattern, files in scope, channel modules that own the raw call)
KINDS = {
    "socket-send": (
        re.compile(r"(?:\b(?:ws|socket|sock)\??|\blink\.socket)\.send\("),
        re.compile(rf"^(?:server/src/|packages/(?:client|host)/|workspace/src/|{BROWSER_CLIENT})"),
        re.compile(rf"^(?:server/src/core/pty/session-(?:io|wire)\.ts|packages/client/(?:transport|node)/|workspace/src/socket-frames\.ts"
                   rf"|{BROWSER_CLIENT}socket\.ts|packages/host/main/mcp/transports/)"),
    ),
    "webcontents-send": (
        re.compile(r"webContents\.send\("),
        re.compile(r"^(?:packages/(?:client|host)/|extension/src/)"),
        None,
    ),
    "post-message": (
        re.compile(r"\bpostMessage\("),
        re.compile(r"^webview/src/"),
        re.compile(r"^webview/src/lib/(?:webview-api|bridge-transport)\.ts$"),
    ),
    "fetch": (
        re.compile(r"\bfetch\("),
        re.compile(CLIENT_SIDE),
        # The one Bridge HTTP client (http.ts, the route-free http-client.ts and its
        # runtime fetch in http-wire.ts; routes: http-routes.ts), and third-party HTTP, not a
        # Bridge route: MCP servers, the web tool, transcription, the preview dev server.
        re.compile(rf"^(?:packages/client/transport/http(?:-client|-wire)?\.ts$"
                   rf"|packages/host/(?:main/mcp/transports/|main/mcp/tools/web\.ts$|transcription\.ts$)"
                   rf"|{BROWSER_CLIENT}preview/dev-server\.ts$)"),
    ),
    "frame-parse": (
        re.compile(r"JSON\.parse\("),
        re.compile(r"^(?:server/src/|packages/|extension/src/|webview/src/|browser-client/src/|workspace/src/)"),
        re.compile(rf"^(?:packages/client/transport/|server/src/core/pty/session-wire\.ts|workspace/src/socket-frames\.ts"
                   rf"|packages/contracts/|{BROWSER_CLIENT}socket\.ts|server/src/core/pty/cli-mod-transport\.ts"
                   rf"|packages/host/main/mcp/transports/|{BROWSER_CLIENT}preview/dev-server\.ts$)"),
    ),
}
COMMENT = re.compile(r"^\s*(?://|\*|/\*)")


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args])


def sources(revision, repo=REPO):
    """Production Bridge sources of a revision, by path below the Bridge root."""
    listing = git(repo, "ls-tree", "-r", "-z", revision, "--", ROOT).decode("utf-8").rstrip("\0").split("\0")
    with subprocess.Popen(["git", "-C", str(repo), "cat-file", "--batch"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as reader:
        for record in listing:
            if not record:
                continue
            meta, path = record.split("\t", 1)
            rel = path[len(ROOT):]
            if meta.split()[1] != "blob" or not rel.endswith((".ts", ".tsx", ".mjs", ".js")) or TEST.search("/" + rel):
                continue
            reader.stdin.write(meta.split()[2].encode("ascii") + b"\n")
            reader.stdin.flush()
            size = int(reader.stdout.readline().split()[2])
            text = reader.stdout.read(size).decode("utf-8", "replace")
            reader.stdout.read(1)
            yield rel, text
        reader.stdin.close()


def counts(revision, repo=REPO):
    found = {}
    for path, text in sources(revision, repo):
        lines = [line for line in text.splitlines() if not COMMENT.match(line)]
        for kind, (pattern, scope, owner) in KINDS.items():
            if not scope.search(path) or (owner and owner.search(path)):
                continue
            if kind == "frame-parse" and not (FRAME_FILES.search(path) or MESSAGE_LISTENER.search(text)):
                continue
            n = sum(len(pattern.findall(line)) for line in lines)
            if n:
                found[f"{path}\t{kind}"] = n
    return found


def baseline(revision, repo=REPO):
    try:
        return json.loads(subprocess.run(["git", "-C", str(repo), "show", f"{revision}:{BASELINE}"],
                                         check=True, capture_output=True).stdout)
    except subprocess.CalledProcessError:
        return None


def wire_debt(base, head, repo=REPO):
    """Convention rows: bypasses above the baseline, a grown or stale baseline."""
    now, allowed, before = counts(head, repo), baseline(head, repo) or {}, baseline(base, repo)
    for key in sorted(now.keys() | allowed.keys()):
        path, kind = key.split("\t")
        have, may = now.get(key, 0), allowed.get(key, 0)
        if have > may:
            yield (f"wire: raw {kind} outside its channel module", path, f"{may} -> {have}")
        elif have < may:
            yield ("wire: baseline above the count, lower it", path, f"{kind} {may} -> {have}")
    if before is not None:  # by kind, so a moved file keeps its entries
        for kind in KINDS:
            was, now_total = total(before, kind), total(allowed, kind)
            if now_total > was:
                yield ("wire: baseline grew", BASELINE, f"{kind} {was} -> {now_total}")


def total(entries, kind):
    return sum(n for key, n in entries.items() if key.endswith("\t" + kind))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    found = counts(args.head)
    if args.write:
        (REPO / BASELINE).write_text(json.dumps(dict(sorted(found.items())), indent=1) + "\n", encoding="utf-8", newline="\n")
    by_kind = {}
    for key, n in found.items():
        by_kind[key.split("\t")[1]] = by_kind.get(key.split("\t")[1], 0) + n
    print(f"WIRE bypasses={sum(found.values())} " + " ".join(f"{k}={v}" for k, v in sorted(by_kind.items())))


if __name__ == "__main__":
    main()
