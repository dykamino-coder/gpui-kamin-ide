//! Project completed lane stacks onto physical axes and publish child geometry/overflow.
use super::*;

#[allow(clippy::too_many_arguments)]
/// KaminIDE patch: Commit lane item positions and final child layouts.
pub(super) fn position(
    tree: &mut impl LayoutGridContainer,
    placed: &mut [Placed],
    rows: bool,
    flow: Size<bool>,
    stack_content: f32,
    stack_start_inset: f32,
    padding_box_inset: Rect<f32>,
    inflow: (&[GridTrack], usize, f32),
    #[cfg(feature = "content_size")] container: &ScrollableOverflowContainer,
) -> Rect<f32> {
    if if rows { flow.width } else { flow.height } {
        for item in placed.iter_mut() {
            // Stretch may have changed size after packing; relative insets remain physical.
            let outer_size = if rows {
                item.size.width + item.margin.horizontal_axis_sum()
            } else {
                item.size.height + item.margin.vertical_axis_sum()
            };
            item.stack_pos = stack_content - item.stack_pos - outer_size;
        }
    }
    #[cfg(feature = "content_size")]
    let mut item_content_size_contribution = super::super::lanes_geometry::inflow_bounds(
        inflow.0,
        inflow.1,
        if rows { flow.height } else { flow.width },
        rows,
        stack_start_inset,
        inflow.2,
        padding_box_inset,
    );
    #[cfg(not(feature = "content_size"))]
    let item_content_size_contribution = {
        let _ = inflow;
        Rect::ZERO
    };
    for (order, p) in placed.iter().enumerate() {
        let (m_start, _) = if rows {
            (p.margin.left, p.margin.right)
        } else {
            (p.margin.top, p.margin.bottom)
        };
        let stack = stack_start_inset + p.stack_pos + m_start + p.stack_relative;
        let location = if rows {
            Point {
                x: stack,
                y: p.grid_pos + p.grid_relative,
            }
        } else {
            Point {
                x: p.grid_pos + p.grid_relative,
                y: stack,
            }
        };
        tree.set_unrounded_layout(
            p.node,
            &Layout {
                order: order as u32,
                location,
                relative_offset: if rows {
                    Point {
                        x: p.stack_relative,
                        y: p.grid_relative,
                    }
                } else {
                    Point {
                        x: p.grid_relative,
                        y: p.stack_relative,
                    }
                },
                size: p.size,
                #[cfg(feature = "content_size")]
                scrollable_overflow_rect: p.scrollable_overflow_rect,
                scrollbar_size: p.scrollbar_size,
                padding: p.padding,
                border: p.border,
                margin: p.margin,
            },
        );
        #[cfg(feature = "content_size")]
        {
            item_content_size_contribution =
                item_content_size_contribution.union(compute_scrollable_overflow_contribution(
                    Point {
                        x: location.x - padding_box_inset.left,
                        y: location.y - padding_box_inset.top,
                    },
                    p.size,
                    p.scrollable_overflow_rect.rect(),
                    p.border,
                    p.overflow,
                    p.contain,
                    container,
                    p.margin,
                ));
        }
    }
    item_content_size_contribution
}
