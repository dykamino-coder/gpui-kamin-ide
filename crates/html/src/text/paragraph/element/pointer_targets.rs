//! Hit testing of the inline boxes of a paragraph by their line fragments
//! (CSS 2.1 §9.4.2; Blink `NGBoxFragmentPainter::HitTestLineBoxFragment`,
//! Gecko `nsLineBox` frames): an inline box has no box of its own in the
//! layout tree, so each line names the boxes of its runs with a hitbox over
//! each fragment, and the host hovers the frontmost one
//! (`gpui::Window::hovered_owner`). The innermost box owns its runs; its
//! ancestors are hovered through the flat tree. Fragments are placed as the
//! paint places a line: its alignment offset, first-line indent and
//! hanging start, the advance of the text before the run.

use crate::text::paragraph::*;
use gpui::{Bounds, Pixels, Window, point, px, size};

impl Paragraph {
    /// Insert the hitboxes of the line fragments of the inline boxes; a
    /// vertical or reversed paragraph is hit-tested by its box only.
    pub(super) fn insert_pointer_targets(&self, bounds: Bounds<Pixels>, window: &mut Window) {
        if !self.pointer_targets || self.vertical || self.lines_reversed {
            return;
        }
        if self.runs.iter().all(|r| r.background_owner == 0) {
            return;
        }
        let segs = self.measure(window);
        let pads = self.line_padding();
        let mut y = bounds.origin.y;
        let (mut r, mut at) = (0, 0);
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
            while r < self.runs.len() && at + self.runs[r].len <= line.range.start {
                at += self.runs[r].len;
                r += 1;
            }
            let (mut k, mut from) = (r, at);
            while k < self.runs.len() && from < line.range.end {
                let to = (from + self.runs[k].len).min(line.range.end);
                let owner = self.runs[k].background_owner;
                let a = from.max(line.range.start);
                if owner != 0 && to > a {
                    let x = start + self.span(&segs, line.range.start, a);
                    let w = self.span(&segs, a, to);
                    let rect = Bounds::new(point(x, top), size(w, self.line_height));
                    window.insert_owned_hitbox(rect, u64::from(owner));
                }
                from += self.runs[k].len;
                k += 1;
            }
        }
    }
}
