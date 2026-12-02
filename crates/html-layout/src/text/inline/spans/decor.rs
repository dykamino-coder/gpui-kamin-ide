//! The decorated pieces of a paragraph (css-text-decor-3 §2.1) and the
//! decorated runs made of them: adjacent pieces with the same decoration at
//! the same place of the list (Blink `ContinuesDecoratedRun`); an atom breaks
//! the run, a hidden piece is not decorated.
//!
//! A kept paragraph keeps its pieces as lengths with an index into a list of
//! the styles of their text (`DecorPiece`, `PieceStyle`), so a paint-only
//! change of an element's text decoration makes its runs again from the
//! element's new values, without the pieces' text or a build
//! (`Paragraph::restyle_decorations`), equal to the runs of a fresh build.
//! A style keeps what the decorations read and shares it with the box tree
//! (the computed style, paint and propagated lines), not a copy of the box
//! style.

use super::piece_style::{DecorInk, PieceStyle};
use crate::style::computed::{Computed, Decor, DecorLen, DecorStyle};
use crate::text::inline::Piece;
use gpui::TextStyle;
use std::collections::HashMap;

/// The style index of an atom (`DecorPiece::style`).
pub(crate) const ATOM: u32 = u32::MAX;
/// The style index of undecorated text outside the paragraph's inline
/// elements: no restyle of an inline element reaches it, so its style is
/// not kept.
pub(crate) const PLAIN: u32 = u32::MAX - 1;

/// A piece of a paragraph as its decorated runs read it: its bytes (0 for an
/// atom) and the index of its text's style in the paragraph's list (`ATOM`).
#[derive(Clone, Copy, Debug)]
pub(crate) struct DecorPiece {
    pub(crate) len: u32,
    pub(crate) style: u32,
}

/// A decoration a paragraph paints line by line at once, without the
/// paragraph's lines: a `solid` or `double` line (patterned lines merge across
/// fragments at the end of a line, `flush_decor`) with no end inset (which
/// measures the decorated box over its lines, `decor_insets`).
pub(crate) fn plain_decor(d: &Decor) -> bool {
    let zero = |l: DecorLen| matches!(l, DecorLen::Px(v) if v == 0.0);
    matches!(d.style, DecorStyle::Solid | DecorStyle::Double)
        && d.inset.is_some_and(|[a, b]| zero(a) && zero(b))
}

/// What the decorated runs read of `pieces`, the pieces of the paragraph of
/// element `owner`: the pieces and the styles of their text, one for the
/// pieces of one box style (an element's text on both sides of a child
/// element too); overlays take no text.
pub(crate) fn decor_pieces(pieces: &[Piece], owner: u64) -> (Vec<DecorPiece>, Vec<PieceStyle>) {
    let mut out: Vec<DecorPiece> = Vec::with_capacity(pieces.len());
    let mut styles: Vec<PieceStyle> = Vec::new();
    // The last style of each element.
    let mut last: HashMap<u64, u32> = HashMap::new();
    for p in pieces {
        match p {
            Piece::Text { text, style } => {
                let len = u32::try_from(text.len()).unwrap_or(u32::MAX);
                let node = style.self_node;
                if (node == 0 || node == owner) && style.decors.is_empty() {
                    out.push(DecorPiece { len, style: PLAIN });
                    continue;
                }
                let shared = (last.get(&style.self_node).copied())
                    .filter(|&at| styles[at as usize].is(style));
                let at = shared.unwrap_or_else(|| {
                    styles.push(PieceStyle::of(style));
                    (styles.len() - 1) as u32
                });
                last.insert(style.self_node, at);
                out.push(DecorPiece { len, style: at });
            }
            Piece::Atom(_) => out.push(DecorPiece {
                len: 0,
                style: ATOM,
            }),
            Piece::Overlay(..) => {}
        }
    }
    (out, styles)
}

/// The decorated runs of `pieces` with the styles `styles` (`decor_pieces`).
pub(crate) fn decor_spans(
    pieces: &[DecorPiece],
    styles: &[PieceStyle],
    base: &TextStyle,
    vcx: crate::values::ValueCx<'_>,
) -> Vec<crate::text::paragraph::DecorSpan> {
    use crate::text::paragraph::{DecorItem, DecorSpan};
    let inks: Vec<DecorInk> = styles.iter().map(PieceStyle::ink).collect();
    let mut out: Vec<DecorSpan> = Vec::new();
    let mut shadow_inks = Vec::new();
    let mut at = 0usize;
    let mut broken = true;
    for p in pieces {
        let len = p.len as usize;
        let end = at + len;
        let ink = match p.style {
            ATOM => {
                broken = true;
                continue;
            }
            PLAIN => None,
            style => inks.get(style as usize),
        };
        if let Some(ink) = ink.filter(|i| !i.decors.is_empty() && !i.hidden && len != 0) {
            let mut items: Vec<DecorItem> = ink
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
                        font: super::super::runs::strut_font(&probe, base, vcx, None),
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
            shadow_inks.push(ink.shadow_ink);
            out.push(DecorSpan {
                range: at..end,
                items,
                skip_ink: ink.skip_ink,
                skip_spaces: ink.skip_spaces,
            });
        }
        if len != 0 {
            broken = false;
        }
        at = end;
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
