//! The scrollable overflow of a paragraph's lines, an output of its layout
//! (CSS Overflow 3 §2.2: line boxes are scrollable overflow, not glyph ink
//! and not the length of the longest line). Each line stands where paint
//! places it (`point_of`): alignment, first-line indent, float cut.
//! The inline axis is physical, as layout's rectangles are (Taffy runs left
//! to right): a right-to-left line too long for its box reaches past the
//! left edge, the side its scroller scrolls to. The block axis counts from
//! the block start, which the block flow transposes for vertical writing
//! (`BlockFlow::output`). So one geometry serves horizontal and vertical
//! writing: the physical axes swap, and a negative indent goes before the
//! start edge, into the unreachable part.

use crate::text::paragraph::*;
use gpui::{Bounds, Pixels, Size, point, px, size};

impl Paragraph {
    /// The union of the laid out line boxes (`self.lines`, block steps `pads`
    /// over `line_height`) in a content box of size `content` whose inline
    /// extent is `along`, in content coordinates (see the module), when it
    /// leaves that box; `None` when every line box lies inside it.
    pub(super) fn line_boxes_overflow(
        &self,
        along: Pixels,
        line_height: Pixels,
        pads: &[(f32, f32)],
        content: Size<Pixels>,
    ) -> Option<Bounds<Pixels>> {
        let (mut first, mut last, mut block) = (px(f32::INFINITY), px(f32::NEG_INFINITY), px(0.));
        for (row, line) in self.lines.iter().enumerate() {
            let (above, below) = pads.get(row).copied().unwrap_or_default();
            let (cut_left, cut_right) = self.flow_cut(row);
            // The first-line indent counts from the start edge (css-text-3
            // §8.1): in RTL the free space already gave it its place.
            let free = along - line.width - line.indent - px(cut_right);
            let lead = if self.wrap.rtl { px(0.) } else { line.indent } + px(cut_left);
            let left = line_offset(self.line_align(row, line), self.wrap.rtl, free) + lead;
            first = first.min(left);
            last = last.max(left + line.width);
            block += line_height + px(above + below);
        }
        if self.lines.is_empty() {
            return None;
        }
        let (inline, across) = if self.vertical {
            (content.height, content.width)
        } else {
            (content.width, content.height)
        };
        if first >= px(0.) && last <= inline && block <= across {
            return None;
        }
        let (first, last) = (first.min(px(0.)), last.max(inline));
        let block = block.max(across);
        Some(if self.vertical {
            Bounds::new(point(px(0.), first), size(block, last - first))
        } else {
            Bounds::new(point(first, px(0.)), size(last - first, block))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(text: &str, width: f32, indent: f32, align: Align, rtl: bool) -> Paragraph {
        let wrap = Wrap {
            rtl,
            ..Wrap::default()
        };
        let mut p = Paragraph::new(text.into(), Vec::new(), px(10.), px(20.), align, wrap);
        let mut l = Line::test(0..text.len(), px(width));
        l.indent = px(indent);
        p.lines = vec![l];
        p
    }

    /// Review 1319-A: `text-indent: -100px` on a 200px line in a 100px box
    /// puts the line at -100..100: nothing lies past the end, the start
    /// part is unreachable, so the far edge stays at the box.
    #[test]
    fn a_negative_indent_reaches_before_the_start_not_past_the_end() {
        let p = line("XXXXXXXXXXXXXXXXXXXX", 200., -100., Align::Left, false);
        let o = p
            .line_boxes_overflow(px(100.), px(20.), &[], size(px(100.), px(20.)))
            .expect("the line starts before the box");
        assert_eq!((o.left(), o.right()), (px(-100.), px(100.)));
        assert_eq!((o.top(), o.bottom()), (px(0.), px(20.)));
    }

    #[test]
    fn a_long_line_reaches_past_its_end_edge_in_either_direction() {
        // A right-to-left line starts at the right edge and runs past the left.
        for (rtl, reach) in [(false, (0., 200.)), (true, (-100., 100.))] {
            let align = if rtl { Align::Right } else { Align::Left };
            let p = line("XXXXXXXXXXXXXXXXXXXX", 200., 0., align, rtl);
            let o = p
                .line_boxes_overflow(px(100.), px(20.), &[], size(px(100.), px(20.)))
                .expect("the line is longer than the box");
            assert_eq!(
                (o.left(), o.right()),
                (px(reach.0), px(reach.1)),
                "rtl {rtl}"
            );
        }
        let fits = line("XXXXX", 50., 0., Align::Center, false);
        let none = fits.line_boxes_overflow(px(100.), px(20.), &[], size(px(100.), px(20.)));
        assert_eq!(none, None, "a centred short line stays in its box");
    }

    /// Review 1319-B: a vertical paragraph's line runs along physical y, and
    /// the lines stack along x: a 200px line in a 100px tall box reaches
    /// y 200, the block extent is the lines' steps.
    #[test]
    fn vertical_lines_overflow_along_y_and_stack_along_x() {
        let mut p = line("XXXXXXXXXXXXXXXXXXXX", 200., 0., Align::Left, false);
        p.vertical = true;
        let o = p
            .line_boxes_overflow(px(100.), px(20.), &[(0., 5.)], size(px(40.), px(100.)))
            .expect("the line is longer than the box is tall");
        assert_eq!((o.top(), o.bottom()), (px(0.), px(200.)));
        assert_eq!((o.left(), o.right()), (px(0.), px(40.)));
        let mut many = line("XXXXXXXXXXXXXXXXXXXX", 200., 0., Align::Left, false);
        many.vertical = true;
        many.lines = vec![many.lines[0].clone(); 3];
        let o = many
            .line_boxes_overflow(px(100.), px(20.), &[], size(px(40.), px(100.)))
            .unwrap();
        assert_eq!(o.right(), px(60.), "three 20px lines across a 40px box");
    }
}
