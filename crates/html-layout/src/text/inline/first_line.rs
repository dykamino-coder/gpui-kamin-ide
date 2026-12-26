//! `::first-line` поверх собранных кусков абзаца: первые `at` байт (длину первой строки даёт
//! замер) одеваются в стиль псевдоэлемента — шрифт, возможности, цвет (свой цвет элемента
//! побеждает, css-pseudo-4 §first-line-inheritance), интерлиньяж и подложка; знаки
//! управления направлением не считаются и не делятся.

use super::Piece;
use super::first_line_background;
use crate::style::computed::{BoxStyle, Computed};

/// Одеть первые `at` байт абзаца в стиль первой строки (`::first-line`).
///
/// Длину первой строки считает замер: до переноса она неизвестна.
/// `block` — стиль самого блока: значения, которые кусок не унаследовал от
/// него, а получил от своего строчного элемента, первая строка не трогает.
pub fn style_first_line(
    pieces: Vec<Piece>,
    at: usize,
    style: &Computed,
    block: &Computed,
) -> Vec<Piece> {
    let mut out: Vec<Piece> = Vec::with_capacity(pieces.len() + 1);
    let mut seen = 0usize;
    for p in pieces {
        match p {
            Piece::Text { style: ref own, .. } if own.reset_context.inline_control => out.push(p),
            Piece::Text { text, style: own } if seen < at => {
                let dress = |base: &BoxStyle| {
                    let mut c = base.clone();
                    c.overlay_font_size(style);
                    // The fictional `::first-line` tag sequence wraps the
                    // line's inline elements (css-pseudo-4
                    // §first-line-inheritance): an element's own color wins
                    // (`display-contents-first-line-002`: green spans).
                    if base.inh.ui.color == block.inh.ui.color {
                        c.overlay_pseudo_color(style.inh.ui.color);
                    }
                    c.inh.font.font_weight =
                        style.inh.font.font_weight.or(base.inh.font.font_weight);
                    c.inh.font.italic = style.inh.font.italic.or(base.inh.font.italic);
                    // Возможности шрифта первой строки, в том числе запрет
                    // подмены начертания (`nsyw`/`nsys`, css-fonts-4 §6.5):
                    // без них полужирный и курсив `::first-line` синтезировались
                    // вопреки `font-synthesis-*: none`. Дописываются ПОСЛЕ
                    // своих: при повторе тега побеждает первая строка.
                    c.inh
                        .font
                        .font_features
                        .extend(style.inh.font.font_features.iter().cloned());
                    c.inh.font.font_synth = (
                        style.inh.font.font_synth.0.or(base.inh.font.font_synth.0),
                        style.inh.font.font_synth.1.or(base.inh.font.font_synth.1),
                        style.inh.font.font_synth.2.or(base.inh.font.font_synth.2),
                    );
                    c.inh.font.font_kerning =
                        style.inh.font.font_kerning.or(base.inh.font.font_kerning);
                    c.inh.font.font_alternates = style
                        .inh
                        .font
                        .font_alternates
                        .clone()
                        .or_else(|| base.inh.font.font_alternates.clone());
                    crate::style::computed::font_family::inherit(&mut c, style, base);
                    c.inh.font.font_settings = style
                        .inh
                        .font
                        .font_settings
                        .clone()
                        .or_else(|| base.inh.font.font_settings.clone());
                    let (own, up) = (&style.inh.font, &base.inh.font);
                    let variations = own.font_variations.as_ref();
                    c.inh.font.font_variations =
                        variations.or(up.font_variations.as_ref()).cloned();
                    c.inh.font.font_optical_sizing =
                        own.font_optical_sizing.or(up.font_optical_sizing);
                    // Коробочная часть первой строки: интерлиньяж и подложка
                    // (css-pseudo-4 §4.1; first-line-line-height-001/002).
                    c.reset_background.background = style
                        .reset_background
                        .background
                        .or(base.reset_background.background);
                    // Красит подложку прогон текста, и берёт он её из
                    // `InlineDecoration::band_color`: слой первой строки накладывается уже ПОСЛЕ
                    // сборки кусков, когда `InlineDecoration::band_color` посчитан по своему
                    // стилю (`c25-pseudo-elmnt-000`: зелёной полосы не было).
                    c.inline_decoration.band_color = first_line_background::paint_color(
                        base.inline_decoration.band_color,
                        style.reset_background.background,
                    );
                    // A band of the first line's own is no element box's.
                    if style.reset_background.background.is_some() {
                        c.inline_decoration.band_owner = 0;
                    }
                    c.inh.font.line_height =
                        style.inh.font.line_height.or(base.inh.font.line_height);
                    // `vertical-align` is not dressed: the line's root inline box
                    // fragment nests inside `::first-line` (css-pseudo-4
                    // §first-text-line), so the pseudo has no parent inline box to
                    // align against, and the property is not inherited by the
                    // line's inline boxes (§first-line-inheritance). Blink makes
                    // the pseudo's style the line box state (`OnBeginPlaceItems`).
                    c
                };
                let len = text.len();
                if seen + len <= at {
                    let dressed = dress(&own);
                    out.push(Piece::Text {
                        text,
                        style: dressed,
                    });
                } else {
                    let mut cut = at - seen;
                    while cut < text.len() && !text.is_char_boundary(cut) {
                        cut += 1;
                    }
                    out.push(Piece::Text {
                        text: text[..cut].to_string(),
                        style: dress(&own),
                    });
                    if cut < text.len() {
                        out.push(Piece::Text {
                            text: text[cut..].to_string(),
                            style: own,
                        });
                    }
                }
                seen += len;
            }
            other => {
                if let Piece::Text { text, .. } = &other {
                    seen += text.len();
                }
                out.push(other);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    //! Source offsets must survive generated bidi isolation around inline content.

    use super::*;

    #[test]
    fn generated_controls_do_not_shorten_the_styled_source_range() {
        let piece = |text: &str, inline_control| Piece::Text {
            text: text.into(),
            style: BoxStyle::from(Computed {
                reset_context: crate::style::computed::StyleGroup::new(
                    crate::style::computed::ResetContext {
                        inline_control,
                        ..Default::default()
                    },
                ),
                ..Computed::default()
            }),
        };
        let first = {
            let mut with_inherited = Computed {
                ..Computed::default()
            };
            with_inherited.inh.font.font_weight = Some(700);
            with_inherited
        };
        for (generated, at, expected) in [(true, 2, "ab"), (false, 5, "ab")] {
            let pieces = style_first_line(
                vec![piece("\u{2068}", generated), piece("abc", false)],
                at,
                &first,
                &Computed::default(),
            );
            let styled: String = pieces
                .iter()
                .filter_map(|p| match p {
                    Piece::Text { text, style }
                        if !text.contains('\u{2068}')
                            && style.inh.font.font_weight == Some(700) =>
                    {
                        Some(text.as_str())
                    }
                    _ => None,
                })
                .collect();
            assert_eq!(styled, expected);
        }
    }

    #[test]
    fn first_line_vertical_align_does_not_reach_the_line_pieces() {
        let mut first = Computed::default();
        first.inh.font.font_weight = Some(700);
        first.inh.text_flow.vertical_align = Some(crate::style::computed::Align::End);
        let piece = Piece::Text {
            text: "abc".into(),
            style: BoxStyle::from(Computed::default()),
        };
        let pieces = style_first_line(vec![piece], 3, &first, &Computed::default());
        let [Piece::Text { style, .. }] = pieces.as_slice() else {
            panic!("one dressed piece expected");
        };
        assert_eq!(style.inh.font.font_weight, Some(700));
        assert_eq!(style.inh.text_flow.vertical_align, None);
    }
}
