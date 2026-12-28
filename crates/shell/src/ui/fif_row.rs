//! Строка результата текстового поиска.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, StyledText, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use std::ops::Range;

/// Хит текстового поиска (одна строка совпадения).
#[derive(Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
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

/// Bytes of the match in the snippet, empty when the host's positions do not fit it.
fn match_range(s: &str, start: usize, end: usize) -> Range<usize> {
    match (byte_offset(s, start), byte_offset(s, end)) {
        (Some(start), Some(end)) if start <= end => start..end,
        _ => 0..0,
    }
}

pub(crate) fn hit_row(
    generation: u64,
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
    let found = match_range(&h.snippet, h.match_start, h.match_end);
    let mark = gpui::HighlightStyle {
        color: Some(rgba(p.text_primary).into()),
        background_color: Some(tint(rgba(p.accent_orange), 0.35).into()),
        ..Default::default()
    };
    let tx = tx.clone();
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
            let _ = tx.try_send(ShellEvent::ActivateFindHit(generation, row_index));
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
        // One line of text: what does not fit is cut at its end. The host keeps the match near the
        // start of the snippet, so it stays in sight.
        .child(
            div()
                .overflow_hidden()
                .text_ellipsis()
                .whitespace_nowrap()
                .font_family("JetBrains Mono")
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_secondary))
                .child(
                    StyledText::new(h.snippet.clone())
                        .with_highlights((!found.is_empty()).then_some((found, mark))),
                ),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::match_range;

    #[test]
    fn search_highlight_uses_host_utf16_offsets() {
        let marked = |s: &'static str, a, b| &s[match_range(s, a, b)];
        assert_eq!(marked("🌲тест ещё", 2, 6), "тест");
        assert_eq!(marked("xёж", 1, 3), "ёж");
        assert_eq!(marked("🌲", 1, 2), "");
    }
}
