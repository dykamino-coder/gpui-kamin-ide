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

use crate::style::computed::{
    BoxStyle, Computed, DECOR_THROUGH, DECOR_UNDER, Decor, DecorLen, DecorStyle,
};
use crate::style::decoration_paint::DecorationPaint;
use crate::style::values::value::Color;
use crate::text::inline::Piece;
use gpui::TextStyle;
use std::collections::HashMap;
use std::rc::Rc;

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

/// What the decorations of a piece's text read of its box style, shared with
/// the box: the computed style and paint (`BoxStyle::used_color`), the
/// propagated lines, the decorating box and the text shadow's mask ink.
#[derive(Clone, Debug)]
pub(crate) struct PieceStyle {
    /// The innermost element of the text (`BoxStyle::self_node`; 0: none).
    pub(crate) node: u64,
    computed: Rc<Computed>,
    paint: Option<Rc<DecorationPaint>>,
    pub(crate) decors: Rc<[Decor]>,
    decor_box: u64,
    shadow_ink: Option<Color>,
}

impl PieceStyle {
    pub(crate) fn of(style: &BoxStyle) -> Self {
        Self {
            node: style.self_node,
            computed: style.style_rc().clone(),
            paint: style.paint.clone(),
            decors: style.decors.clone(),
            decor_box: style.decor_box,
            shadow_ink: style.tree.text_shadow_ink,
        }
    }

    /// `style` gives the same values.
    fn is(&self, style: &BoxStyle) -> bool {
        let paint = match (&self.paint, &style.paint) {
            (Some(a), Some(b)) => Rc::ptr_eq(a, b),
            (a, b) => a.is_none() && b.is_none(),
        };
        paint
            && self.node == style.self_node
            && Rc::ptr_eq(&self.computed, style.style_rc())
            && self.decor_box == style.decor_box
            && self.shadow_ink == style.tree.text_shadow_ink
            && (Rc::ptr_eq(&self.decors, &style.decors) || self.decors == style.decors)
    }

    /// The text of an inline element of the paragraph of element `owner`:
    /// its decoration may change alone.
    pub(crate) fn inline(&self, owner: u32) -> bool {
        self.node != 0 && self.node != u64::from(owner)
    }

    /// A box style with these values, for `BoxStyle::redecorated`, which
    /// reads nothing else of the box.
    pub(crate) fn to_box(&self) -> BoxStyle {
        let mut style = BoxStyle::shared(self.computed.clone());
        style.self_node = self.node;
        style.paint = self.paint.clone();
        style.decors = self.decors.clone();
        style.decor_box = self.decor_box;
        style.tree.text_shadow_ink = self.shadow_ink;
        style
    }

    /// These values with the propagated lines `decors`.
    pub(crate) fn with_decors(&self, decors: Rc<[Decor]>) -> Self {
        Self {
            decors,
            ..self.clone()
        }
    }

    /// A propagated underline and line-through reach the text.
    pub(crate) fn lines(&self) -> (bool, bool) {
        let has = |line: u8| self.decors.iter().any(|d| d.lines & line != 0);
        (has(DECOR_UNDER), has(DECOR_THROUGH))
    }

    fn ink(&self) -> DecorInk {
        let c = &self.computed;
        DecorInk {
            hidden: c.inh.ui.hidden == Some(true),
            decors: self.decors.clone(),
            skip_ink: c.inh.text_ink.skip_ink != Some(0),
            skip_spaces: c.inh.text_ink.skip_spaces.unwrap_or(3),
            shadow_ink: self.shadow_ink,
        }
    }
}

/// The values of a piece's style its decorations read.
struct DecorInk {
    hidden: bool,
    decors: Rc<[Decor]>,
    skip_ink: bool,
    skip_spaces: u8,
    shadow_ink: Option<Color>,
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
