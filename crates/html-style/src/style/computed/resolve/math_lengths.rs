//! Math function trees (`Len::Math`, css-values-4 §10.10) in the explicit
//! length context and in the viewport and container folds of the cascade.

use super::len_cx::LenCx;
use super::len_px::FontCx;
use crate::style::values::value::{Len, MathEval, Sum};
use crate::values::ValueCx;

impl LenCx<'_> {
    /// The length-percentage terms of a tree the cascade did not fold (a node
    /// outside inheritance, or a percentage leaf): the context viewport, font
    /// and percentage basis are substituted without arena writes. Without a
    /// basis a tree that compares a percentage with a length stays unresolved.
    pub(super) fn math_terms(self, l: Len, vcx: ValueCx<'_>) -> Option<(f32, f32)> {
        let mut viewport = false;
        let sum = l.math_sum(vcx, |s| {
            let folded = self
                .viewport
                .is_some_and(|vp| s.fold_viewport(vp.size, vp.vertical, vp.container));
            viewport |= folded;
            let font = self.font.is_some_and(|f| {
                s.fold_font(f.font_px, || glyph_units(f, vcx))
                    | f.line_px.is_some_and(|line| s.fold_line(line))
            });
            let percent = self.basis.is_some_and(|b| s.fold_percent(b));
            folded | font | percent
        });
        if viewport {
            crate::values::viewport_reads::note(vcx);
        }
        sum?.length_percentage()
    }
}

impl Len {
    /// The cascade's font step for a tree kept outside the length fields (a
    /// grid track size): font-relative and `lh` leaves folded by `font`.
    pub fn fold_font_math(self, font: FontCx<'_>, vcx: ValueCx<'_>) -> Len {
        self.resolve_math(vcx, |s| {
            s.fold_font(font.font_px, || glyph_units(font, vcx))
                | font.line_px.is_some_and(|line| s.fold_line(line))
        })
    }

    /// A tree with a percentage leaf for layout (`Len::math_evaluator`), the
    /// font-relative leaves folded by `font`.
    pub fn math_layout(self, font: FontCx<'_>, vcx: ValueCx<'_>) -> Option<(u64, MathEval)> {
        self.math_evaluator(vcx, |s| {
            s.fold_font(font.font_px, || glyph_units(font, vcx))
                | font.line_px.is_some_and(|line| s.fold_line(line))
        })
    }
}

/// A viewport or container fold of a tree: a folded leaf is a viewport read
/// (an axis without a query container is the viewport's).
pub(super) fn fold_math(l: Len, vcx: ValueCx<'_>, mut fold: impl FnMut(&mut Sum) -> bool) -> Len {
    let mut folded = false;
    let resolved = l.resolve_math(vcx, |s| {
        let one = fold(s);
        folded |= one;
        one
    });
    if folded {
        crate::values::viewport_reads::note(vcx);
    }
    resolved
}

/// Glyph metrics of the context as `[cap, ch, ex, ic]`, the `glyph_units` order.
fn glyph_units(font: FontCx<'_>, vcx: ValueCx<'_>) -> [f32; 4] {
    font.units.unwrap_or_else(|| {
        let (ch, ex) = crate::style::font_metrics::horizontal(font.family, font.metric_px, vcx);
        [
            crate::style::font_metrics::vertical(font.family, font.metric_px, vcx).2,
            ch,
            ex,
            crate::style::font_metrics::ideographic(font.family, font.metric_px, vcx),
        ]
    })
}
