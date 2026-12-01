//! KaminIDE patch: the measured leaf of a text element, keyed across passes.
//!
//! A text leaf used to be a closure without a layout key, so the frame tree
//! never claimed it: every pass made a new leaf, its ancestors were new nodes
//! with empty caches, and every unchanged text was shaped and wrapped again
//! (a document that builds a paragraph as a row of word leaves measured each
//! word in every frame that laid it out). Blink reuses a box's cached layout
//! result while its inputs and constraint space are unchanged
//! (layout_box_hot.cc:72, `LayoutBox::CachedLayoutResult`), and Gecko keeps a
//! clean line and a block's intrinsic sizes between reflows
//! (nsBlockFrame.cpp:3687 `ReflowDirtyLines`, :837 `mCachedIntrinsics`).
//! Here the leaf carries a key of everything its measure reads, so a pass
//! claims the previous leaf with its Taffy cache, and the element takes the
//! lines that leaf's last measure made (`inherit_outputs`): a size from the
//! cache comes with the lines it was measured with.

use super::{TextLayout, TextLayoutInner};
use crate::{
    App, AvailableSpace, CompactMeasure, MeasuredBox, MeasuredContent, Pixels, SharedString, Size,
    TextRun, TextStyle, WhiteSpace, Window,
};
use std::any::Any;
use std::hash::{Hash, Hasher};
use std::rc::Rc;

/// The measure of a text element's leaf and everything it reads.
pub(super) struct TextMeasure {
    pub(super) element_state: TextLayout,
    pub(super) text: SharedString,
    pub(super) runs: Vec<TextRun>,
    pub(super) text_style: TextStyle,
    pub(super) font_size: Pixels,
    pub(super) line_height: Pixels,
    pub(super) break_ligatures: bool,
}

/// The layout key of a text leaf: its text, runs (paint fields included, as
/// the shaped lines carry them) and the style values its measure reads.
/// `None` for truncated text, whose measure rebuilds its text per width.
pub(super) fn text_key(
    text: &SharedString,
    runs: &[TextRun],
    style: &TextStyle,
    font_size: Pixels,
    line_height: Pixels,
    break_ligatures: bool,
) -> Option<u64> {
    if style.text_overflow.is_some() {
        return None;
    }
    // Deterministic across passes and processes; SipHash keeps equal keys
    // for equal inputs only (a collision would take another text's size).
    let mut hasher = std::hash::DefaultHasher::new();
    text.as_ref().hash(&mut hasher);
    runs.hash(&mut hasher);
    style.font().hash(&mut hasher);
    (style.white_space == WhiteSpace::Normal).hash(&mut hasher);
    (style.line_clamp, style.letter_spacing).hash(&mut hasher);
    (font_size, line_height, break_ligatures).hash(&mut hasher);
    Some(hasher.finish())
}

impl CompactMeasure for TextMeasure {
    type Compact = Self;

    fn measure(
        &mut self,
        known: Size<Option<Pixels>>,
        available: Size<AvailableSpace>,
        _geometry: MeasuredBox,
        window: &mut Window,
        cx: &mut App,
    ) -> MeasuredContent {
        let (size, baseline) = self.measure_text(known, available, window, cx);
        (size, baseline, None, None).into()
    }

    fn compact(&mut self) -> Option<Self> {
        None
    }

    fn retire_outputs(&mut self) -> Option<Rc<dyn Any>> {
        Some(Rc::new(self.element_state.clone()))
    }

    fn inherit_outputs(&mut self, outputs: Rc<dyn Any>) {
        let Some(previous) = outputs.downcast_ref::<TextLayout>() else {
            return;
        };
        if Rc::ptr_eq(&previous.0, &self.element_state.0) {
            return;
        }
        let lines: Option<TextLayoutInner> = previous.0.borrow().clone();
        let mut slot = self.element_state.0.borrow_mut();
        if slot.is_none() {
            *slot = lines;
        }
    }
}
