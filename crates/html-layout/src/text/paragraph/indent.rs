//! `text-indent` of a paragraph (css-text-3 §7.1): a length the cascade resolved
//! and a percentage of the containing block, known only once the width is.

use crate::style::computed::BoxStyle;
use crate::style::computed::FontCx;
use crate::style::values::value::{Len, MathExpr, calc_get};
use crate::values::ValueCx;
use gpui::CalcExpr as _;
use std::hash::{Hash, Hasher};
use std::sync::Arc;

/// The indent of the first line; a negative one leads the line out of the box.
#[derive(Clone, PartialEq, Debug)]
pub struct Indent {
    /// The length part in pixels: the whole indent when the width is unknown.
    pub px: f32,
    /// The share of the containing block's width: `10%` is `0.1`.
    pub pct: f32,
    /// `max(24px, 50% - 1em)`: a function of the width that `px + pct` cannot
    /// express. `px` then holds its value at a zero width.
    pub math: Option<Arc<MathExpr>>,
    /// `each-line`: repeated after every forced break.
    pub each_line: bool,
    /// `hanging`: every line BUT the one that would have it.
    pub hanging: bool,
}

/// The indent as a paragraph keeps it. Few paragraphs have one, and their frame
/// storage is multiplied by the number of paragraphs of a page.
#[derive(Default, Clone, Hash, Debug)]
pub(crate) struct KeptIndent(Option<Arc<Indent>>);

impl From<Indent> for KeptIndent {
    fn from(indent: Indent) -> Self {
        Self((indent != Indent::NONE).then(|| Arc::new(indent)))
    }
}

impl std::ops::Deref for KeptIndent {
    type Target = Indent;

    fn deref(&self) -> &Indent {
        static NONE: Indent = Indent::NONE;
        self.0.as_deref().unwrap_or(&NONE)
    }
}

impl Indent {
    const NONE: Self = Self {
        px: 0.0,
        pct: 0.0,
        math: None,
        each_line: false,
        hanging: false,
    };

    pub fn of(style: &BoxStyle, vcx: ValueCx<'_>) -> Self {
        let flow = &style.inh.text_flow;
        let mut math = None;
        let (pct, px) = match flow.text_indent {
            Some(Len::Px(v)) => (0.0, v),
            Some(Len::Pct(k)) => (k, 0.0),
            Some(Len::Calc(i)) => calc_get(i, vcx).pct_px().unwrap_or_default(),
            Some(tree @ Len::Math(_)) => {
                math = tree.math_layout(FontCx::FALLBACK, vcx).map(Arc::new);
                (0.0, math.as_deref().map_or(0.0, |m| m.eval(0.0)))
            }
            _ => (0.0, 0.0),
        };
        Self {
            px,
            pct,
            math,
            each_line: flow.text_indent_each_line == Some(true),
            hanging: flow.text_indent_hanging == Some(true),
        }
    }

    /// The indent in pixels for a containing block `basis` wide.
    pub(crate) fn at(&self, basis: f32) -> f32 {
        match &self.math {
            Some(math) => math.eval(basis),
            None => self.px + self.pct * basis,
        }
    }
}

impl Default for Indent {
    fn default() -> Self {
        Self::NONE
    }
}

impl Hash for Indent {
    fn hash<H: Hasher>(&self, h: &mut H) {
        [self.px.to_bits(), self.pct.to_bits()].hash(h);
        self.math.as_ref().map(|m| m.hash64()).hash(h);
        [self.each_line, self.hanging].hash(h);
    }
}
