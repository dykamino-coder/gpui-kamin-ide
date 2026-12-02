//! Read both completed physical baseline sets from independently measured subtrees.

use super::*;
use crate::MeasuredContent;

impl LayoutMeasurement {
    /// Measure size and both physical first/last sets without device-pixel rounding.
    /// Complete line metadata is retained in the subtree for fragment consumers.
    pub fn measure_physical_baselines(
        &mut self,
        available: Size<AvailableSpace>,
        window: &mut Window,
        cx: &mut App,
    ) -> MeasuredContent {
        let (size, first_y, last_y) = self.measure(available, window, cx);
        let output = self
            .tree
            .computed_layout_output(self.root)
            .expect(EXPECT_MESSAGE)
            .expect("the subtree completed full layout");
        // KaminIDE patch: what the subtree reaches past its border box (CSS
        // Overflow 3 §2.2), relative to that box, under its own clipping and
        // containment, as `overflow_extent` reads it from the window's tree.
        let style = self.tree.style(self.root).expect(EXPECT_MESSAGE);
        let reach = taffy::compute_scrollable_overflow_contribution(
            taffy::Point::ZERO,
            output.size,
            taffy::in_border_box(
                output.scrollable_overflow_rect,
                self.tree.unrounded_layout(self.root).border,
            ),
            style.overflow,
            style.contain,
            false,
        );
        let s = self.scale_factor;
        let overflow = crate::Bounds {
            origin: crate::point(Pixels(reach.left / s), Pixels(reach.top / s)),
            size: crate::size(
                Pixels((reach.right - reach.left) / s),
                Pixels((reach.bottom - reach.top) / s),
            ),
        };
        MeasuredContent {
            overflow: Some(overflow),
            first_y,
            last_y,
            first_x: output
                .baselines_x
                .first
                .map(|value| Pixels(value / self.scale_factor)),
            last_x: output
                .baselines_x
                .last
                .map(|value| Pixels(value / self.scale_factor)),
            ..MeasuredContent::new(size)
        }
    }
}
