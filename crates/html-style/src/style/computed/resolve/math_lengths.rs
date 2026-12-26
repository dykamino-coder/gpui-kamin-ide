//! Math function trees (`Len::Math`, css-values-4 §10.10) in the explicit
//! length context and in the viewport and container folds of the cascade.

use super::len_cx::LenCx;
use super::len_px::FontCx;
use crate::style::values::value::{Len, MathExpr, Sum};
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
    /// Whether the value has a percentage anywhere: a bare one, a term of a
    /// `calc()` sum (cancelled to 0% included) or a leaf of a math function
    /// tree. In a property whose grammar is a `<length>` alone such a value
    /// is invalid as a whole: a percentage leaf there has the percent type,
    /// which does not add to or compare with a length (css-values-4 §10.9.1;
    /// Blink `ConsumeLength` takes only the length category).
    pub fn has_percentage(self, vcx: ValueCx<'_>) -> bool {
        match self {
            Len::Pct(_) => true,
            Len::Calc(i) => {
                let s = crate::style::values::value::calc_get(i, vcx);
                s.has_percentage || s.pct != 0.0
            }
            Len::Math(_) => self.math_any(vcx, |s| s.has_percentage || s.pct != 0.0),
            _ => false,
        }
    }

    /// Whether a length the cascade is done with waits for a percentage basis:
    /// a percentage, or a sum or math function that kept one.
    pub fn needs_basis(self) -> bool {
        matches!(self, Len::Pct(_) | Len::Calc(_) | Len::Math(_))
    }

    /// The cascade's font step for a tree kept outside the length fields (a
    /// grid track size): font-relative and `lh` leaves folded by `font`.
    pub fn fold_font_math(self, font: FontCx<'_>, vcx: ValueCx<'_>) -> Len {
        self.resolve_math(vcx, |s| {
            s.fold_font(font.font_px, || glyph_units(font, vcx))
                | font.line_px.is_some_and(|line| s.fold_line(line))
        })
    }

    /// The cascade's font step for a length kept outside the length fields (a
    /// grid track size): the font-relative and `lh` terms of a mixed sum fold
    /// as `resolve_em` folds them (`collapse_mixed` keeps the percentage);
    /// a tree folds by `fold_font_math`.
    pub fn fold_font_len(self, font: FontCx<'_>, vcx: ValueCx<'_>) -> Len {
        match self {
            Len::Calc(i) => {
                let mut s = crate::style::values::value::calc_get(i, vcx);
                let font_folded = s.fold_font(font.font_px, || glyph_units(font, vcx));
                let line_folded = font.line_px.is_some_and(|line| s.fold_line(line));
                if font_folded | line_folded {
                    s.collapse_mixed(vcx).unwrap_or(self)
                } else {
                    self
                }
            }
            Len::Math(_) => self.fold_font_math(font, vcx),
            other => other,
        }
    }

    /// A tree with a percentage leaf for layout (`Len::math_evaluator`), the
    /// font-relative leaves folded by `font`.
    pub fn math_layout(self, font: FontCx<'_>, vcx: ValueCx<'_>) -> Option<MathExpr> {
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

#[cfg(test)]
mod tests {
    use crate::style::computed::Computed;

    /// `value` changes nothing after `valid` in `property`: it is invalid.
    fn rejected(property: &str, valid: &str, value: &str) -> bool {
        let doc = crate::values::DocumentValues::detached(crate::style::css::Media::default());
        let mut c = Computed::default();
        c.apply_one(property, valid, doc.values());
        let before = c.clone();
        c.apply_one(property, value, doc.values());
        c == before
    }

    #[test]
    fn a_percentage_in_a_math_function_invalidates_a_length_only_property() {
        // css-values-4 type checking: where percentages resolve against
        // nothing, a percentage leaf has the percent type and the function
        // fails; the declaration is dropped, the earlier value stays.
        for (property, valid, value) in [
            ("column-width", "50px", "max(100px, 10%)"),
            ("box-shadow", "1px 1px red", "max(1px, 1%) 0 red"),
            ("text-shadow", "1px 1px red", "0 min(2px, 5%) red"),
            ("border-top-width", "2px", "clamp(1px, 10%, 3px)"),
            ("outline-offset", "2px", "max(1px, 1%)"),
            ("border-spacing", "2px", "min(4px, 1%)"),
            ("filter", "blur(2px)", "blur(max(1px, 1%))"),
            ("transform", "translateZ(2px)", "translateZ(max(1px, 1%))"),
        ] {
            assert!(rejected(property, valid, value), "{property}: {value}");
        }
        // The same functions without a percentage stay valid.
        assert!(!rejected("column-width", "50px", "max(100px, 10em)"));
        assert!(!rejected(
            "box-shadow",
            "1px 1px red",
            "max(1px, 1em) 0 red"
        ));
        // A `<length-percentage>` keeps it.
        assert!(!rejected("padding-left", "2px", "max(1px, 1%)"));
    }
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
