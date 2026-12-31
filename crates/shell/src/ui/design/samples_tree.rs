//! A tree on the page Design, made of the lines of the real trees.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::icon_theme::{file_img, folder_img};
use crate::ui::ds::state::{DesignAction, DesignState};
use crate::ui::focus_ring::focusable;
use crate::ui::pane::tree;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// Every line: its path, whether it is a folder, what stands at its end.
const LINES: [(&str, bool, &str); 10] = [
    ("src", true, ""),
    ("src/host", true, ""),
    ("src/host/index.ts", false, "13 KB"),
    ("src/host/layout-store.ts", false, "2.5 KB"),
    ("src/host/json-file-store.ts", false, "1.8 KB"),
    ("src/exthost", true, ""),
    ("src/exthost/api.ts", false, "3.0 KB"),
    ("src/exthost/loader.ts", false, "8.2 KB"),
    ("package.json", false, "1.2 KB"),
    ("README.md", false, "4.1 KB"),
];

pub(crate) fn sample_tree(
    design: &DesignState,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let strip = tree::strip("ds-tree");
    let open = |path: &str| design.tree_expanded.contains(path);
    let seen = LINES.iter().filter(|(path, ..)| {
        let above = path.match_indices('/').map(|(at, _)| &path[..at]);
        above.into_iter().all(open)
    });
    let lines = seen.map(|&(path, folder, size)| {
        let id = SharedString::from(format!("ds-tree:{path}"));
        let name = path.rsplit('/').next().unwrap_or(path);
        let chosen = tree::Selected::of(design.tree_selected == path, 1);
        let picture = if folder {
            folder_img(name, open(path), false, p)
        } else {
            file_img(name, p)
        };
        let tx = tx.clone();
        let line = tree::line(
            id.clone(),
            strip,
            path.matches('/').count() as f32,
            chosen,
            p,
            move |_| {
                let action = DesignAction::TreeClick(path.to_string(), folder);
                let _ = tx.try_send(ShellEvent::Cz(CzEvent::DesignSample(action)));
            },
        )
        .child(tree::lead(tree::Lead::of(folder, open(path)), p))
        .child(picture.flex_shrink_0().size(px(tree::ICON)))
        .child(tree::name(name, id.clone(), None, p))
        .child(
            div()
                .flex_shrink_0()
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_muted))
                .child(size),
        );
        focusable(line, &id, tree::RADIUS, rgba(p.accent_primary))
    });
    div()
        .w_full()
        .max_w(px(380.0))
        .p(px(m::SPACE_2))
        .rounded(px(m::RADIUS_MD))
        .border_1()
        .border_color(rgba(p.line))
        .child(strip.around(div().flex().flex_col().children(lines)))
        .into_any_element()
}
