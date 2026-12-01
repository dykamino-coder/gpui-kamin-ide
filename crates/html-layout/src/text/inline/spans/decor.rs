//! The decorated pieces of a paragraph (css-text-decor-3 §2.1) and the
//! decorated runs made of them: adjacent pieces with the same decoration at
//! the same place of the list (Blink `ContinuesDecoratedRun`); an atom breaks
//! the run, a hidden piece is not decorated.
//!
//! A paragraph keeps what of each piece its decorations read (`DecorPiece`),
//! so a paint-only change of an element's text decoration makes its runs
//! again from the element's new values, without the pieces' text or a build
//! (`Paragraph::restyle_decorations`), equal to the runs of a fresh build.

use crate::style::computed::{BoxStyle, Computed, Decor, DecorLen, DecorStyle};
use crate::style::values::value::Color;
use crate::text::inline::Piece;
use gpui::TextStyle;
use std::rc::Rc;

/// What the decorated runs read of one piece of a paragraph.
#[derive(Clone, Debug)]
pub(crate) struct DecorPiece {
    /// Bytes of text; 0 for an atom.
    pub(crate) len: usize,
    /// An atom breaks a decorated run.
    pub(crate) atom: bool,
    /// The innermost element of the text (`BoxStyle::self_node`; 0: none).
    pub(crate) node: u64,
    pub(crate) ink: DecorInk,
    /// The box style of the text, one value for adjacent pieces of one
    /// element style (`None` for an atom).
    pub(crate) style: Option<Rc<BoxStyle>>,
}

/// The values of a piece's style its decorations read.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct DecorInk {
    hidden: bool,
    pub(crate) decors: Rc<[Decor]>,
    skip_ink: bool,
    skip_spaces: u8,
    shadow_ink: Option<Color>,
}

impl DecorInk {
    /// The decoration values of `style`.
    pub fn of(style: &BoxStyle) -> Self {
        Self {
            hidden: style.inh.ui.hidden == Some(true),
            decors: style.decors.clone(),
            skip_ink: style.inh.text_ink.skip_ink != Some(0),
            skip_spaces: style.inh.text_ink.skip_spaces.unwrap_or(3),
            shadow_ink: style.tree.text_shadow_ink,
        }
    }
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
/// element `owner`; overlays take no text. The box style is kept for the
/// text of an inline element only (whose decoration may change alone).
pub(crate) fn decor_pieces(pieces: &[Piece], owner: u64) -> Vec<DecorPiece> {
    let mut out: Vec<DecorPiece> = Vec::with_capacity(pieces.len());
    // The last kept box style of each element.
    let mut last: std::collections::HashMap<u64, Rc<BoxStyle>> = Default::default();
    for p in pieces {
        match p {
            Piece::Text { text, style } => {
                let node = style.self_node;
                let kept = (node != 0 && node != owner).then(|| {
                    // Pieces of one element style share its box style, its
                    // text on both sides of a child element too.
                    let shared = last.get(&node).filter(|s| {
                        Rc::ptr_eq(s.style_rc(), style.style_rc()) && s.decors == style.decors
                    });
                    let kept = shared.cloned().unwrap_or_else(|| Rc::new(style.clone()));
                    last.insert(node, kept.clone());
                    kept
                });
                out.push(DecorPiece {
                    len: text.len(),
                    atom: false,
                    node,
                    ink: DecorInk::of(style),
                    style: kept,
                });
            }
            Piece::Atom(_) => out.push(DecorPiece {
                len: 0,
                atom: true,
                node: 0,
                ink: DecorInk::default(),
                style: None,
            }),
            Piece::Overlay(..) => {}
        }
    }
    out
}

/// The decorated runs of `pieces` (`decor_pieces`).
pub(crate) fn decor_spans(
    pieces: &[DecorPiece],
    base: &TextStyle,
    vcx: crate::values::ValueCx<'_>,
) -> Vec<crate::text::paragraph::DecorSpan> {
    use crate::text::paragraph::{DecorItem, DecorSpan};
    let mut out: Vec<DecorSpan> = Vec::new();
    let mut shadow_inks = Vec::new();
    let mut at = 0usize;
    let mut broken = true;
    for p in pieces {
        if p.atom {
            broken = true;
            continue;
        }
        let end = at + p.len;
        let ink = &p.ink;
        if !ink.decors.is_empty() && !ink.hidden && p.len != 0 {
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
        if p.len != 0 {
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
