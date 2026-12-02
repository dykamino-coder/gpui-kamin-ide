//! The scrollable overflow of a paragraph's lines, an output of its layout
//! (CSS Overflow 3 §2.2: line boxes are scrollable overflow, not glyph ink
//! and not the length of the longest line). Each line stands where paint
//! places it (`point_of`): alignment, first-line indent, float cut.
//! The rectangle is physical, as every rectangle of layout's scrollable
//! overflow is (Taffy `scrollable_overflow`): a right-to-left line too long
//! for its box reaches past the left edge, the side its scroller scrolls to,
//! and a vertical paragraph's lines take the quarter turn paint gives them,
//! so vertical-rl lines stack leftwards and sideways-lr lines run upwards.
//! A negative indent goes before the start edge, into the unreachable part.

use crate::text::paragraph::*;
use gpui::{Bounds, Pixels, Size, point, px};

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
        let flat = Bounds::from_corners(point(first, px(0.)), point(last, block));
        let boxed = Bounds::new(point(px(0.), px(0.)), content);
        let lines = if self.vertical {
            self.turned(flat, boxed)
        } else {
            flat
        };
        let reach = lines.union(&boxed);
        (reach != boxed).then_some(reach)
    }

    /// The atoms' own scrollable overflow at their places in the lines, in a
    /// horizontal paragraph's content box of size `content` (CSS Overflow 3
    /// §2.2): an atom is its own layout root, its line carries only its width,
    /// so what its boxes reach past it (`AtomBox::reach`) is added here, at
    /// the place prepaint gives the atom (`atom_origins_in`). `None` when no
    /// atom reaches past its box.
    pub(super) fn atoms_overflow(
        &self,
        content: Size<Pixels>,
        window: &mut gpui::Window,
    ) -> Option<Bounds<Pixels>> {
        if self.vertical || !self.atom_boxes.iter().any(|b| b.reach.is_some()) {
            return None;
        }
        let frame = Bounds::new(point(px(0.), px(0.)), content);
        let origins = self.atom_origins_in(frame, self.atom_boxes.len(), window);
        self.atom_boxes
            .iter()
            .zip(origins)
            .filter_map(|(b, at)| Some(Bounds::new(at? + b.reach?.origin, b.reach?.size)))
            .reduce(|a, b| a.union(&b))
    }

    /// The physical image of `flat`, a rectangle in a vertical paragraph's
    /// flat frame (inline along x, lines stacking along y), in the box
    /// `boxed`: the quarter turn paint gives the lines (`vertical_transform`
    /// on `vertical_paint_bounds`), so clockwise lines stack from the right
    /// edge and run down, counter-clockwise ones (sideways-lr) stack from the
    /// left and run up, and clockwise vertical-lr ones start at the left.
    fn turned(&self, flat: Bounds<Pixels>, boxed: Bounds<Pixels>) -> Bounds<Pixels> {
        let painted = self.vertical_paint_bounds(boxed, boxed.origin, 1.0);
        let m = self.vertical_transform(painted, 1.0);
        let [a, b] = [flat.origin, flat.bottom_right()].map(|p| m.apply(p));
        Bounds::from_corners(
            point(a.x.min(b.x), a.y.min(b.y)),
            point(a.x.max(b.x), a.y.max(b.y)),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::size;

    /// The quarter turn maps through a matrix: equal to a hundredth of a pixel.
    fn near(v: Pixels, want: f32) -> bool {
        (f32::from(v) - want).abs() < 0.01
    }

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
        // Review 1319, finding 2: clockwise lines stack from the right edge
        // (vertical-rl): the third reaches past the left one, the side the
        // scroller's reversed block axis scrolls to.
        assert!(
            near(o.left(), -20.) && near(o.right(), 40.),
            "vertical-rl {o:?}"
        );
    }

    /// Review 1319, finding 2: counter-clockwise lines (sideways-lr) stack
    /// from the left edge and run up from the bottom: a 200px line in a
    /// 100px tall box reaches 100px above the top, its inline end.
    #[test]
    fn sideways_lr_lines_run_up_and_stack_rightwards() {
        let mut p = line("XXXXXXXXXXXXXXXXXXXX", 200., 0., Align::Left, false);
        p.vertical = true;
        p.vertical_ccw = true;
        p.lines = vec![p.lines[0].clone(); 3];
        let o = p
            .line_boxes_overflow(px(100.), px(20.), &[], size(px(40.), px(100.)))
            .expect("the line is longer than the box is tall");
        assert!(near(o.top(), -100.) && near(o.bottom(), 100.), "{o:?}");
        assert!(near(o.left(), 0.) && near(o.right(), 60.), "{o:?}");
    }
}
