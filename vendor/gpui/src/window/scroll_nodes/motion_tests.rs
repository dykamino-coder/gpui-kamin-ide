use super::*;
use crate::{TestAppContext, div, px, size};

struct Empty;

impl Render for Empty {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

#[crate::test]
fn replayed_device_motion_survives_large_css_coordinates(cx: &mut TestAppContext) {
    let view = cx.add_window(|_, _| Empty);
    view.update(cx, |_, window, _| {
        window.scale_factor = 1.25;
        window.scroll_interest_margin = px(100.);
        let handle = ScrollHandle::new();
        handle.set_max_offset(point(px(0.), px(1_000_000.)));
        handle.set_offset(point(px(0.), px(-112_000.8)));
        let clip = Bounds::new(Point::default(), size(px(100.), px(100.)));
        window.invalidator.set_phase(DrawPhase::Prepaint);
        let (_, mut prepaint) = window.record_retained_prepaint(|window| {
            window.with_scroll_node_prepaint(&handle, clip, |_| {});
        });
        window.invalidator.set_phase(DrawPhase::Paint);
        let (_, mut paint) = window.record_retained_paint(|window| {
            window.with_scroll_node_paint(ScrollNodeId::of(&handle), |_| {});
        });
        for offset in [-112_001.6, -112_002.4, -112_003.2] {
            std::mem::swap(&mut window.rendered_frame, &mut window.next_frame);
            window.next_frame.clear();
            handle.set_offset(point(px(0.), px(offset)));
            let plan = window
                .plan_scrolled_replay(&prepaint, &paint, None)
                .unwrap();
            window.invalidator.set_phase(DrawPhase::Prepaint);
            prepaint = window.replay_retained_prepaint_scrolled(&prepaint, &plan);
            window.invalidator.set_phase(DrawPhase::Paint);
            paint = window.replay_retained_paint_scrolled(&paint, &plan);
            assert_eq!(
                scroll_step(
                    &window.rendered_frame.scroll_nodes,
                    &window.next_frame.scroll_nodes,
                    1.25
                ),
                Some(Ok((0, -1)))
            );
            // A real fractional displacement still cannot copy device pixels.
            let mut fractional = window.next_frame.scroll_nodes.clone();
            fractional[0].replayed_motion = Some(point(ScaledPixels(0.), ScaledPixels(-0.25)));
            assert_eq!(
                scroll_step(&window.rendered_frame.scroll_nodes, &fractional, 1.25),
                Some(Err("fractional_step"))
            );
        }
    })
    .unwrap();
}
