//! Lazy bidi resolution for original text, RTL and neutral spacer replacements.

use super::{
    Paragraph,
    bidi::{ResolvedBidi, VisualRuns},
};
use std::ops::Range;
use unicode_bidi::Level;

impl Paragraph {
    pub(in crate::text::paragraph) fn resolved_rtl_visual(
        &self,
        range: &Range<usize>,
    ) -> Option<VisualRuns> {
        self.prepared()
            .rtl_bidi
            .get_or_init(|| Box::new(ResolvedBidi::new(&self.text, Some(Level::rtl()))))
            .visual(&self.text, range)
    }

    pub(in crate::text::paragraph) fn resolved_visual(
        &self,
        range: &Range<usize>,
        neutral: bool,
    ) -> Option<VisualRuns> {
        let forced = if self.plaintext.is_some() && (!neutral || !self.wrap.rtl) {
            None
        } else {
            Some(if self.wrap.rtl {
                Level::rtl()
            } else {
                Level::ltr()
            })
        };
        let prepared = self.prepared();
        if neutral {
            let (text, bidi) = &**prepared.neutral_bidi.get_or_init(|| {
                let mut text = self.text.to_string();
                for &at in &self.spacers {
                    if text.get(at..at + 3) == Some("\u{feff}") {
                        text.replace_range(at..at + 3, "\u{fffc}");
                    }
                }
                let bidi = ResolvedBidi::new(&text, forced);
                Box::new((text, bidi))
            });
            bidi.visual(text, range)
        } else {
            prepared
                .bidi
                .get_or_init(|| Box::new(ResolvedBidi::new(&self.text, forced)))
                .visual(&self.text, range)
        }
    }
}
