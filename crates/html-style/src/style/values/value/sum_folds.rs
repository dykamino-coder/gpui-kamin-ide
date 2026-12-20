//! Base substitutions into one leaf of a math function tree (`Sum`): the
//! steps the cascade and layout run as each basis becomes known.

use super::Sum;

impl Sum {
    /// Folds font-relative terms into pixels by the `em` size and glyph metrics.
    /// `false`: there were no font-relative terms.
    pub fn fold_font(&mut self, em: f32, glyphs: impl FnOnce() -> [f32; 4]) -> bool {
        if self.em == 0.0 && self.ch == 0.0 && self.ex == 0.0 && self.ic == 0.0 && self.cap == 0.0 {
            return false;
        }
        let [cap, ch, ex, ic] =
            if self.ch != 0.0 || self.ex != 0.0 || self.ic != 0.0 || self.cap != 0.0 {
                glyphs()
            } else {
                [0.0; 4]
            };
        self.px += self.em * em + self.ch * ch + self.ex * ex + self.ic * ic + self.cap * cap;
        self.em = 0.0;
        self.ch = 0.0;
        self.ex = 0.0;
        self.ic = 0.0;
        self.cap = 0.0;
        true
    }

    /// Folds the percentage term by its basis in pixels; `false`: there was
    /// none.
    pub fn fold_percent(&mut self, basis: f32) -> bool {
        if !self.has_percentage && self.pct == 0.0 {
            return false;
        }
        self.px += self.pct * basis;
        self.pct = 0.0;
        self.has_percentage = false;
        true
    }

    /// Folds the `lh` term by the line height; `false`: there was none.
    pub fn fold_line(&mut self, line: f32) -> bool {
        if self.lh == 0.0 {
            return false;
        }
        self.px += self.lh * line;
        self.lh = 0.0;
        true
    }
}
