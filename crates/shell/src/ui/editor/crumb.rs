//! The row over an open file: where it lies, what can be done with it.

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::ds::buttons;
use crate::ui::icon::ui_icon;
use crate::ui::pane::{self, Face, SMALL};
use gpui::prelude::*;
use gpui::{Div, FontWeight, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

const TEXT: f32 = 12.3;

/// The folders of `path` and its name: from the folder of the session, else from
/// the home folder `~`, else from the disk.
fn parts(path: &str, root: Option<&str>, home: &str) -> (Vec<String>, String) {
    let path = path.replace('/', "\\");
    let under = |base: &str| {
        let base = base.replace('/', "\\");
        let base = base.trim_end_matches('\\');
        let inside = !base.is_empty()
            && path.is_char_boundary(base.len())
            && path.len() > base.len()
            && path[..base.len()].to_lowercase() == base.to_lowercase()
            && path[base.len()..].starts_with('\\');
        inside.then(|| path[base.len() + 1..].to_string())
    };
    let shown = match root.and_then(under) {
        Some(inside) => inside,
        None => under(home).map_or(path.clone(), |inside| format!("~\\{inside}")),
    };
    let mut parts: Vec<String> = (shown.split('\\'))
        .filter(|part| !part.is_empty())
        .map(String::from)
        .collect();
    let name = parts.pop().unwrap_or_default();
    (parts, name)
}

pub(crate) fn crumb(
    path: &str,
    root: Option<&str>,
    preview: bool,
    dirty: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> Div {
    let home = crate::environment::var("USERPROFILE").unwrap_or_default();
    let (folders, name) = parts(path, root, &home);
    let ink = rgba(p.text_muted);
    // Where there is no place for all the folders the first ones are cut.
    let mut way = div()
        .flex()
        .items_center()
        .justify_end()
        .gap(px(5.0))
        .min_w(px(0.))
        .overflow_hidden();
    for folder in folders {
        way = way
            .child(div().flex_shrink_0().child(SharedString::from(folder)))
            .child(
                ui_icon("chevron-right", 12.0)
                    .flex_shrink_0()
                    .text_color(ink),
            );
    }
    let send = |event: EdEvent| {
        let tx = tx.clone();
        move |_: &mut gpui::App| {
            let _ = tx.try_send(ShellEvent::Ed(event.clone()));
        }
    };
    let save = dirty.then(|| {
        let press = send(EdEvent::SaveFile);
        buttons::custom(
            "editor-save",
            7.0,
            p,
            move |_, cx| press(cx),
            |button| {
                button
                    .flex_shrink_0()
                    .flex()
                    .items_center()
                    .gap(px(7.0))
                    .h(px(24.0))
                    .px(px(10.0))
                    .bg(rgba(p.pill))
                    .text_color(rgba(p.pill_ink))
                    .hover(|s| s.opacity(0.9))
                    .child("Save")
                    .child(div().text_color(rgba(p.pill_ink_2)).child("Ctrl+S"))
            },
        )
    });
    div()
        .flex()
        .flex_shrink_0()
        .items_center()
        .gap(px(5.0))
        .h(px(32.0))
        .pl(px(m::SPACE_4))
        .pr(px(10.0))
        .text_size(px(TEXT))
        .text_color(ink)
        .whitespace_nowrap()
        .child(way)
        .child(
            div()
                .flex_shrink_0()
                .max_w(gpui::relative(0.7))
                .truncate()
                .font_weight(FontWeight::MEDIUM)
                .text_color(rgba(p.text_secondary))
                .child(SharedString::from(name)),
        )
        .when(preview, |row| {
            row.child(
                div()
                    .flex_shrink_0()
                    .ml(px(m::SPACE_2))
                    .text_color(rgba(p.accent_orange))
                    .child("Read-only preview"),
            )
        })
        .child(div().flex_1())
        .children(save)
        .child(pane::button(
            "editor-find-btn",
            "search",
            "Find in file (Ctrl+F)",
            SMALL,
            Face::Plain,
            p,
            send(EdEvent::EditorFind),
        ))
        .child(pane::button(
            "editor-locate-btn",
            "circle-dot",
            "Show in the file tree",
            SMALL,
            Face::Plain,
            p,
            send(EdEvent::LocateSelectedFile),
        ))
}

#[cfg(test)]
mod tests {
    use super::parts;

    #[test]
    fn the_way_begins_at_the_nearest_known_folder() {
        let way = |path: &str| {
            let (folders, name) = parts(path, Some("C:/Work/App"), "C:\\Users\\Me");
            format!("{} | {name}", folders.join(">"))
        };
        assert_eq!(way("c:\\work\\app\\src\\main.rs"), "src | main.rs");
        assert_eq!(way("C:/Work/App/readme.md"), " | readme.md");
        assert_eq!(way("C:\\Work\\Apple\\a.txt"), "C:>Work>Apple | a.txt");
        assert_eq!(way("C:\\Users\\Me\\notes\\n.txt"), "~>notes | n.txt");
        assert_eq!(way("D:\\x.txt"), "D: | x.txt");
    }
}
