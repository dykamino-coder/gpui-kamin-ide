//! A far child crosses an interest boundary without requesting layout again.

use super::*;
use crate::window::retained_layout::release_frame_layouts;
use crate::{div, px, size, point, IntoElement, ParentElement, Styled, ScrollHandle, Render, Context, TestAppContext, ScrollNodeId};
#[path = "../scroll_replay/snapshot_ops.rs"]
mod snapshot_ops;

struct Empty;
struct LayoutCount(Rc<Cell<usize>>);
impl crate::LayoutObserver for LayoutCount {
    fn request_layout(&mut self, _: LayoutId, _: &Window) { self.0.set(self.0.get() + 1); }
    fn prepaint(&mut self, _: &mut Window) -> bool { true }
}
impl Render for Empty {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement { div() }
}

#[crate::test]
fn incoming_children_use_the_original_layout_and_publish_before_replay(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window.update(cx, |_, window, cx| {
        let queue = PreparedSubtrees::default();
        let owner = RetainedLayoutTree::default();
        let painted = Rc::new(Cell::new(0));
        let layouts = Rc::new(Cell::new(0));
        let clip = Bounds::new(Point::default(), size(px(100.), px(50.)));
        let handle = ScrollHandle::new();
        handle.set_max_offset(point(px(0.), px(10000.)));
        let node = ScrollNodeId::of(&handle);
        let p = painted.clone();
        window.invalidator.set_phase(DrawPhase::Prepaint);
        let mut tree = owner.enter(window, |window| {
            let mut tree = div().w(px(100.)).h(px(10000.)).children((0..3).map(|i| {
                let p = p.clone();
                div().absolute().top(px(6000. + i as f32 * 20.)).w(px(20.)).h(px(20.)).bg(crate::rgb(0xff0000))
                    .observe_layout(LayoutCount(layouts.clone()))
                    .cull_far(Box::new(move |_, _, _| {
                        let p = p.clone();
                        Some(Box::new(move |_| p.set(p.get() + 1)))
                    }))
            })).into_any_element();
            tree.layout_as_root(size(AvailableSpace::Definite(px(100.)), AvailableSpace::Definite(px(50.))), window, cx);
            tree
        });
        window.invalidator.set_phase(DrawPhase::Prepaint);
        let (_, prepaint) = window.record_retained_prepaint(|window| {
            queue.enter(|| window.with_scroll_node_prepaint(&handle, clip, |window| {
                owner.enter(window, |window| tree.prepaint(window, cx));
            }));
        });
        assert_eq!(queue.pending(), 3);
        window.invalidator.set_phase(DrawPhase::Paint);
        let (_, paint) = window.record_retained_paint(|window| {
            window.with_scroll_node_paint(node, |window| tree.paint(window, cx));
        });
        assert_eq!(painted.get(), 3);
        std::mem::swap(&mut window.rendered_frame, &mut window.next_frame);
        window.next_frame.clear();
        release_frame_layouts();
        handle.set_offset(point(px(0.), px(-6000.)));
        let plan = window.plan_scrolled_replay(&prepaint, &paint, None).expect("the layout is retained past the original interest");
        let mut held = plan.clone();
        assert!(queue.protect(window, &mut held));
        assert!(held.is_still(), "an unprepared visible child keeps the old placement");
        assert_eq!(handle.offset().y, px(-6000.), "the input target survives the preparation barrier");
        window.invalidator.set_phase(DrawPhase::Prepaint);
        let (_, _next) = window.record_retained_prepaint(|window| {
            let next = window.replay_retained_prepaint_scrolled(&prepaint, &plan);
            queue.replayed(&prepaint, &next);
            let count = owner.enter(window, |window| queue.prepaint(window, cx, Duration::MAX));
            assert_eq!(count, 3);
        });
        window.invalidator.set_phase(DrawPhase::Paint);
        let next_paint = window.replay_retained_paint_scrolled_preparing(&paint, &plan, |window| {
            assert_eq!(queue.paint(window, cx, Duration::ZERO), 1);
            assert_eq!(queue.pending(), 2, "a paint budget leaves the remaining children queued");
            let mut held = plan.clone();
            assert!(queue.protect(window, &mut held), "ready but unpublished children still protect the viewport");
            assert!(held.is_still());
            assert_eq!(queue.prepaint(window, cx, Duration::MAX), 0, "finish ready paint before preparing more children");
            assert_eq!(queue.paint(window, cx, Duration::ZERO), 1);
            assert_eq!(queue.pending(), 1);
            assert_eq!(queue.paint(window, cx, Duration::ZERO), 1);
        });
        assert_eq!(queue.pending(), 0);
        assert!(window.rendered_frame.scene.layer(0).unwrap().scene().paint_operations.is_empty(),
            "publication must not alter a previously submitted frame's layer content");
        assert_eq!(layouts.get(), 3, "preparation never requests the child's layout again");
        let mut released = plan.clone();
        assert!(!queue.protect(window, &mut released));
        assert!(!released.is_still(), "a published child releases the requested placement");
        assert!(next_paint.replayable_with_groups());
        let drawn = snapshot_ops::drawn(&window.next_frame.scene);
        assert!(drawn.iter().any(|op| matches!(op, crate::scene::PaintOperation::Primitive(crate::scene::Primitive::Quad(_)))), "the newly prepared child is drawn in this replay");
    }).unwrap();
}
