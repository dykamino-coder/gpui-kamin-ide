"""Check explicit shell UI dependencies across the entire committed tree."""

import subprocess

from git_blobs import read_blob
from rust_layer_paths import dependencies


SHELL = "crates/shell/src/"
# Allow each existing reference once. A new leaf or another use in the same
# component needs review even when it would fit into an existing use group.
KNOWN = {
    # The focus regression test drives RootView through chat closure.
    "ui/context_menu.rs": ("use crate::{root::RootView, ui::focus_ring, web::held};", {"root::RootView"}),
    # Preserve synchronous display in the frame that GPUI requests the tooltip.
    "ui/tooltip.rs": ("if let Some(Some(root)) = window.root::<crate::root::RootView>() {", {"root::RootView"}),
    # GPUI listeners bind Enter, Shift+Enter and Escape to the window context.
    "ui/term_find.rs": ("use crate::root::RootView;", {"root::RootView"}),
    # Painting and scrolling share the state layer's terminal cell metrics.
    "ui/term_canvas.rs": ("use crate::root::{TERM_CELL_H, TERM_CELL_W};", {"root::TERM_CELL_H", "root::TERM_CELL_W"}),
    "ui/term_scrollbar.rs": ("use crate::root::TERM_CELL_H;", {"root::TERM_CELL_H"}),
}


def violations(filename, source):
    known_line, allowed = KNOWN.get(filename, ("", set()))
    remaining = allowed.copy()
    lines = source.split("\n")
    for path, number in dependencies(source, filename, ()):
        if path.partition("::")[0] not in ("state", "root"):
            continue
        if path in remaining and lines[number - 1].strip() == known_line:
            remaining.remove(path)
            continue
        yield "shell UI layer: state dependency", SHELL + filename, f"line {number}: {path}"


def shell_ui_debt(head, repo):
    listing = subprocess.check_output(
        ["git", "-C", str(repo), "ls-tree", "-rz", head, "--", SHELL + "ui/", SHELL + "ui.rs"]
    )
    with subprocess.Popen(["git", "-C", str(repo), "cat-file", "--batch"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE) as reader:
        for record in listing.decode("utf-8").split("\0"):
            if record.endswith(".rs"):
                meta, path = record.split("\t", 1)
                yield from violations(path.removeprefix(SHELL), read_blob(reader, meta.split()[2]))
    if reader.returncode:
        raise subprocess.CalledProcessError(reader.returncode, reader.args)
