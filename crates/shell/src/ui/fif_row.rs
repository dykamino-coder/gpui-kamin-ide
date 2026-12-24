//! Строка результата текстового поиска.

use crate::colors::{rgba, tint};
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Хит текстового поиска (одна строка совпадения).
#[derive(Clone)]
pub struct TextHit {
    pub rel: String,
    pub abs: String,
    pub line: u32,
    pub match_start: usize,
    pub match_end: usize,
    pub snippet: String,
}
/// Хост возвращает позиции в кодовых единицах UTF-16 (String.indexOf).
fn byte_offset(s: &str, units: usize) -> Option<usize> {
    let mut pos = 0;
    for (byte, ch) in s.char_indices() {
        if pos == units {
            return Some(byte);
        }
        pos += ch.len_utf16();
    }
    (pos == units).then_some(s.len())
}

fn split3(s: &str, a: usize, b: usize) -> (String, String, String) {
    match (byte_offset(s, a), byte_offset(s, b)) {
        (Some(a), Some(b)) if a <= b => {
            (s[..a].to_string(), s[a..b].to_string(), s[b..].to_string())
        }
        _ => (s.to_string(), String::new(), String::new()),
    }
}

pub(crate) fn hit_row(
    row_index: usize,
    h: &TextHit,
    first: bool,
    reveal: &crate::ui::row_reveal::RowReveal,
    tx: &smol::channel::Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let base = if first {
        tint(rgba(p.accent_primary), 0.14)
    } else {
        gpui::transparent_black().into()
    };
    // Ховер = активная строка (оригинал двигает active по `onMouseEnter`)
    let (before, mtch, after) = split3(&h.snippet, h.match_start, h.match_end);
    let tx = tx.clone();
    let abs = h.abs.clone();
    let line = h.line;
    // Результаты поиска доступны через Tab с видимым кольцом фокуса.
    div()
        .id(SharedString::from(format!("fif-{}-{}", h.abs, h.line)))
        .focus_ring(
            &format!("fif-{}-{}", h.abs, h.line),
            4.0,
            rgba(p.accent_primary),
        )
        .relative()
        .when(first, |row| row.child(reveal.marker()))
        .flex()
        .flex_col()
        .gap(px(2.0))
        .px(px(14.0))
        .py(px(6.0))
        .rounded(px(m::RADIUS_XS))
        .bg(base)
        .cursor_pointer()
        .on_mouse_move({
            let tx = tx.clone();
            move |_, _, _| {
                // `onMouseEnter` оригинала: подсвечена ровно ОДНА строка —
                // наведение ПЕРЕНОСИТ активную, а не красит вторую поверх
                let _ = tx.try_send(ShellEvent::OverlayRowHover("fif", row_index));
            }
        })
        .on_press(move |_, _| {
            let _ = tx.try_send(ShellEvent::Ed(EdEvent::OpenFileAt(abs.clone(), line)));
            let _ = tx.try_send(ShellEvent::Ed(EdEvent::SetFileMode("files")));
            let _ = tx.try_send(ShellEvent::CloseFindInFiles);
        })
        // header: rel + :line
        .child(
            div()
                .flex()
                .items_baseline()
                .gap(px(4.0))
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_muted))
                .child(
                    div()
                        .min_w(px(0.))
                        .overflow_hidden()
                        .text_ellipsis()
                        .whitespace_nowrap()
                        .child(h.rel.clone()),
                )
                .child(div().flex_shrink_0().child(format!(":{}", h.line))),
        )
        // snippet (mono) с подсветкой совпадения
        .child(
            div()
                .flex()
                .overflow_hidden()
                .whitespace_nowrap()
                .font_family("JetBrains Mono")
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_secondary))
                // `.itemSnippet` (`FindInFiles.module.css:78-85`) — ОДНА
                // строка `nowrap/overflow/ellipsis` с тремя инлайн-детьми.
                // `flex_shrink_0` у префикса и совпадения выталкивал `<mark>`
                // за `overflow_hidden`: у оригинала эллипсис режет ХВОСТ, и
                // совпадение остаётся видно. `items_baseline` —
                // фон `<mark>` по line-box, а не по высоте ряда
                .items_baseline()
                .child(
                    div()
                        .min_w(px(0.))
                        .overflow_hidden()
                        .whitespace_nowrap()
                        .child(before),
                )
                .child(
                    div()
                        .flex_shrink_0()
                        .rounded(px(2.0))
                        .bg(tint(rgba(p.accent_orange), 0.35))
                        .text_color(rgba(p.text_primary))
                        .child(mtch),
                )
                .child(
                    div()
                        .min_w(px(0.))
                        .overflow_hidden()
                        .text_ellipsis()
                        .child(after),
                ),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::split3;

    #[test]
    fn search_highlight_uses_host_utf16_offsets() {
        let (before, found, after) = split3("🌲тест ещё", 2, 6);
        assert_eq!(before, "🌲");
        assert_eq!(found, "тест");
        assert_eq!(after, " ещё");
        assert_eq!(split3("xёж", 1, 3).1, "ёж");
        assert_eq!(split3("🌲", 1, 2).0, "🌲");
    }
}
