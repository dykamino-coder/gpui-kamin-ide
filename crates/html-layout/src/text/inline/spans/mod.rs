//! Прогоны по кускам: перенос, сдвиги, высота строки, интервалы, оформление, слова, автопробелы.

mod autospace;
mod bidi_spacing;
mod position;
mod spacing;
pub use crate::text::inline::spans::autospace::autospace_spans;
pub(super) use crate::text::inline::spans::autospace::ideographic;
pub use crate::text::inline::spans::bidi_spacing::{bidi_letter_spans, block_letter_spacing};
pub use crate::text::inline::spans::position::rel_spans;
pub use crate::text::inline::spans::position::shift_spans;
pub use crate::text::inline::spans::spacing::letter_spans;
pub use crate::text::inline::spans::spacing::word_spans;

use crate::style::computed::Computed;
use crate::style::values::value::Len;
use crate::text::inline::*;
use gpui::TextStyle;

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

/// Куски с украшениями (css-text-decor-3 §2.1) и их украшенные прогоны:
/// смежные куски с тем же украшением на том же месте списка (Blink
/// `ContinuesDecoratedRun`); атом прогон рвёт. Скрытый кусок не украшается.
pub fn decor_spans(
    pieces: &[Piece],
    base: &TextStyle,
    vcx: crate::values::ValueCx<'_>,
) -> Vec<crate::text::paragraph::DecorSpan> {
    use crate::text::paragraph::{DecorItem, DecorSpan};
    let mut out: Vec<DecorSpan> = Vec::new();
    let mut shadow_inks = Vec::new();
    let mut at = 0usize;
    let mut broken = true;
    for p in pieces {
        match p {
            Piece::Text { text, style } => {
                let end = at + text.len();
                if !style.decors.is_empty() && style.inh.ui.hidden != Some(true) && !text.is_empty()
                {
                    let mut items: Vec<DecorItem> = style
                        .decors
                        .iter()
                        .map(|d| {
                            let probe = {
                                let mut with_inherited = Computed {
                                    ..Computed::default()
                                };
                                with_inherited.inh.font.font_family = d.font.family.clone();
                                with_inherited.inh.font.monospace = d.font.monospace;
                                with_inherited.inh.font.font_weight = d.font.weight;
                                with_inherited.inh.font.italic = d.font.italic;
                                with_inherited.inh.font.font_stretch = d.font.stretch;
                                with_inherited
                            };
                            DecorItem {
                                decor: d.clone(),
                                font: super::runs::strut_font(&probe, base, vcx, None),
                                group: at..end,
                            }
                        })
                        .collect();
                    if !broken
                        && let Some(prev) = out.last()
                        && prev.range.end == at
                    {
                        for (k, item) in items.iter_mut().enumerate() {
                            if let Some(pi) = prev.items.get(k)
                                && pi.decor == item.decor
                            {
                                item.group.start = pi.group.start;
                            }
                        }
                    }
                    shadow_inks.push(style.tree.text_shadow_ink);
                    out.push(DecorSpan {
                        range: at..end,
                        items,
                        skip_ink: style.inh.text_ink.skip_ink != Some(0),
                        skip_spaces: style.inh.text_ink.skip_spaces.unwrap_or(3),
                    });
                }
                if !text.is_empty() {
                    broken = false;
                }
                at = end;
            }
            Piece::Atom(_) => broken = true,
            Piece::Overlay(..) => {}
        }
    }
    for i in (0..out.len().saturating_sub(1)).rev() {
        let (head, tail) = out.split_at_mut(i + 1);
        let (cur, next) = (&mut head[i], &tail[0]);
        for (k, item) in cur.items.iter_mut().enumerate() {
            if let Some(ni) = next.items.get(k)
                && ni.group.start == item.group.start
            {
                item.group.end = ni.group.end;
            }
        }
    }
    // Resolve mask ink after decorated groups are identified: a shadow must
    // preserve the decorating box's geometry across differently colored runs.
    for (span, ink) in out.iter_mut().zip(shadow_inks) {
        if let Some(ink) = ink {
            for item in &mut span.items {
                item.decor.color = ink;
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
            _ => out.push((
                range,
                owner,
                ui.cursor
                    .as_deref()
                    .and_then(crate::interactive::hitbox::css_cursor),
            )),
        }
    }
    out
}
