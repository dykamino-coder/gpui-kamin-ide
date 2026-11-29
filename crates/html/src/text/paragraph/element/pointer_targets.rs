//! Hit testing of the inline boxes of a paragraph by their line fragments
//! (CSS 2.1 §9.4.2; Blink `NGBoxFragmentPainter::HitTestLineBoxFragment`,
//! Gecko `nsLineBox` frames): an inline box has no box of its own in the
//! layout tree, so each line names the boxes of its text with a hitbox over
//! each fragment, and the host hovers the frontmost one
//! (`gpui::Window::hovered_owner`). A piece of text names its innermost box
//! (`text::inline::pointer_spans`), apart from the box whose band it paints;
//! that box's ancestors are hovered through the flat tree. Fragments are
//! placed as the paint places a line: its alignment offset, first-line
//! indent and hanging start, the advance of the text before the span.

use crate::text::paragraph::*;
use gpui::{Bounds, HitOwner, Pixels, Window, point, px, size};

/// The inline boxes of a paragraph's text: the key space of their document
/// (`gpui::HitOwner::space`) and, in text order, the byte range of the text
/// each node key names.
#[derive(Debug, Clone, PartialEq)]
pub struct PointerTargets {
    pub space: u64,
    pub spans: Vec<(std::ops::Range<usize>, u64)>,
}

impl Paragraph {
    /// Hit-test the line fragments of the inline boxes (pointer states read).
    pub fn pointer_targets(mut self, targets: Option<PointerTargets>) -> Self {
        self.pointer_targets = targets
            .filter(|t| !t.spans.is_empty())
            .map(std::rc::Rc::new);
        self
    }

    /// Insert the hitboxes of the line fragments of the inline boxes; a
    /// vertical or reversed paragraph is hit-tested by its box only.
    pub(super) fn insert_pointer_targets(&self, bounds: Bounds<Pixels>, window: &mut Window) {
        let Some(targets) = self.pointer_targets.clone() else {
            return;
        };
        if self.vertical || self.lines_reversed {
            return;
        }
        let segs = self.measure(window);
        let pads = self.line_padding();
        let mut y = bounds.origin.y;
        let mut s = 0;
        for (i, line) in self.lines.iter().enumerate() {
            let (above, below) = pads.get(i).copied().unwrap_or((0.0, 0.0));
            let top = y + px(above);
            y += self.line_height + px(above + below);
            let free = bounds.size.width - line.width - line.indent - px(self.flow_cut(i).1);
            let hang = self.hang_first(line.range.start);
            let shift = self.span(&segs, line.range.start, line.range.start + hang);
            let lead = if self.wrap.rtl { px(0.) } else { line.indent } - shift;
            let start = bounds.origin.x
                + line_offset(self.line_align(i, line), self.wrap.rtl, free)
                + lead
                + px(self.flow_cut(i).0);
            let spans = &targets.spans;
            while s < spans.len() && spans[s].0.end <= line.range.start {
                s += 1;
            }
            let mut k = s;
            while k < spans.len() && spans[k].0.start < line.range.end {
                let (range, key) = (&spans[k].0, spans[k].1);
                let (a, to) = (
                    range.start.max(line.range.start),
                    range.end.min(line.range.end),
                );
                if to > a {
                    let x = start + self.span(&segs, line.range.start, a);
                    let w = self.span(&segs, a, to);
                    let rect = Bounds::new(point(x, top), size(w, self.line_height));
                    let owner = HitOwner {
                        space: targets.space,
                        key,
                    };
                    window.insert_owned_hitbox(rect, owner);
                }
                k += 1;
            }
        }
    }
}
