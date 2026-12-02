//! Прогоны по кускам: перенос, сдвиги, высота строки, интервалы, оформление, слова, автопробелы.

mod autospace;
mod bidi_spacing;
pub(crate) mod decor;
mod piece_style;
mod position;
mod spacing;
pub use crate::text::inline::spans::autospace::autospace_spans;
pub(super) use crate::text::inline::spans::autospace::ideographic;
pub use crate::text::inline::spans::bidi_spacing::{bidi_letter_spans, block_letter_spacing};
pub(crate) use crate::text::inline::spans::decor::{DecorPiece, decor_pieces, decor_spans};
pub(crate) use crate::text::inline::spans::piece_style::PieceStyle;
pub use crate::text::inline::spans::position::rel_spans;
pub use crate::text::inline::spans::position::shift_spans;
pub use crate::text::inline::spans::spacing::letter_spans;
pub use crate::text::inline::spans::spacing::word_spans;

use crate::style::computed::Computed;
use crate::style::values::value::Len;
use crate::text::inline::*;

/// Text coordinates shared by all span collectors; atoms occupy no text bytes.
fn text_ranges(
    pieces: &[Piece],
) -> impl Iterator<Item = (std::ops::Range<usize>, &str, &BoxStyle)> {
    let mut at = 0;
    pieces.iter().filter_map(move |piece| {
        let Piece::Text { text, style } = piece else {
            return None;
        };
        let range = at..at + text.len();
        at = range.end;
        Some((range, text.as_str(), style))
    })
}

fn text_size(style: &Computed, base: f32) -> f32 {
    match style.inh.font.font_size {
        Some(Len::Px(v)) => v,
        _ => base,
    }
}

/// Правила переноса ПО КУСКАМ: отрезок байт готового текста → своё правило.
///
/// `word-break` и `overflow-wrap`, заданные на вложенном `<span>`, действуют
/// только на его знаки. Пока правило собиралось одно на абзац, всё заданное
/// внутри пропадало целиком.
pub fn wrap_spans(
    pieces: &[Piece],
    base: &Computed,
) -> Vec<(std::ops::Range<usize>, crate::text::paragraph::Wrap)> {
    // Правила абзаца целиком — с ними сравнивается каждый кусок: в список
    // попадает только тот, у кого они ДРУГИЕ. Без сравнения `<span>` со своим
    // `white-space` внутри `pre` неотличим от родителя, и перенос ему
    // запрещён вместе со всем абзацем.
    let whole = crate::text::paragraph::wrap_of(base);
    let mut out = Vec::new();
    for (range, text, style) in text_ranges(pieces) {
        let (at, end) = (range.start, range.end);
        if text.is_empty() {
            continue;
        }
        let w = crate::text::paragraph::wrap_of(style);
        if w != whole {
            out.push((at..end, w));
        }
    }
    out
}

/// Высота строки ПО КУСКАМ: отрезок байт → своя `line-height` в точках.
///
/// §10.8: высоту строчной коробки задают куски, а не блок — у каждого своя
/// коробка отступа высотой `line-height`, и полулидинг считается от НЕЁ.
/// Отдаётся только кусок со СВОИМ значением: унаследованное блок уже учёл.
pub fn line_height_spans(
    pieces: &[Piece],
    inherited: &Computed,
    base_size: f32,
    normal: f32,
    fonts: &crate::text::text_fonts::TextFonts,
    vcx: crate::values::ValueCx<'_>,
) -> Vec<(std::ops::Range<usize>, gpui::Pixels)> {
    let mut out = Vec::new();
    for (range, text, style) in text_ranges(pieces) {
        let (at, end) = (range.start, range.end);
        if text.is_empty() {
            continue;
        }
        if (style.inh.font.line_height != inherited.inh.font.line_height
            || style.inh.font.font_size != inherited.inh.font.font_size)
            && let Some(lh) = style.inh.font.line_height
        {
            let size = text_size(style, base_size);
            let px_of = match lh {
                Len::Px(v) => Some(v),
                Len::Pct(k) => Some(k * size),
                Len::Em(k) => Some(k * size),
                _ => None,
            };
            match px_of {
                Some(v) => out.push((at..end, gpui::px(v))),
                None => out.push((
                    at..end,
                    gpui::px(crate::text::metrics::normal_px(
                        normal,
                        style.used_font(base_size, vcx).size_px,
                        fonts,
                    )),
                )),
            }
        }
    }
    out
}

/// The boxes the pointer hits over the text (`Paragraph::pointer_targets`):
/// a text piece names its innermost box, the element of its style
/// (`BoxStyle::self_node`; the block's own text the block), with the cursor
/// its style asks for; a piece that is no target (`visibility: hidden`,
/// `pointer-events: none`, CSS 2.1 §11.2, css-ui-4 §5.2) names none: the box
/// behind it takes the pointer. Adjacent pieces of one box are one span.
/// Blink: `NGBoxFragmentPainter::HitTestLineBoxFragment`.
pub fn pointer_spans(
    pieces: &[Piece],
    mut cursor: impl FnMut(&BoxStyle) -> gpui::CursorStyle,
) -> Vec<(std::ops::Range<usize>, u64, Option<gpui::CursorStyle>)> {
    let mut out: Vec<(std::ops::Range<usize>, u64, Option<gpui::CursorStyle>)> = Vec::new();
    for (range, text, style) in text_ranges(pieces) {
        let ui = &style.inh.ui;
        let none = ui.hidden == Some(true) || ui.pointer_events_none == Some(true);
        let owner = style.self_node;
        if none || owner == 0 || text.is_empty() {
            continue;
        }
        match out.last_mut() {
            Some((at, o, _)) if *o == owner && at.end == range.start => at.end = range.end,
            _ => out.push((range, owner, Some(cursor(style)))),
        }
    }
    out
}
