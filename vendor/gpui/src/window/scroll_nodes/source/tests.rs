//! Липкие узлы получают движение относительных предков до ближайшей области прокрутки.

use super::*;
use crate::{TestAppContext, div, size, window::DrawPhase};

struct Empty;

impl Render for Empty {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

#[crate::test]
fn implicit_follower_composes_projection_and_scrollport(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.invalidator.set_phase(DrawPhase::Prepaint);
            let handle = ScrollHandle::new();
            handle.set_max_offset(point(px(1000.), px(1000.)));
            let (projection, sticky) = (Rc::new(()), Rc::new(()));
            let clip = Bounds::new(Point::default(), size(px(100.), px(100.)));
            window.with_scroll_node_prepaint(&handle, clip, |window| {
                window.with_scroll_follower_prepaint(
                    ScrollNodeId::of_token(&projection),
                    Some(&handle),
                    Rc::new(|change| point(-change.x * 2., px(0.))),
                    |window| {
                        // A deferred sticky draw reopens only its owner.
                        let stack = std::mem::take(&mut window.next_frame.scroll_node_stack);
                        window
                            .next_frame
                            .scroll_node_stack
                            .push(*stack.last().unwrap());
                        window.with_scroll_follower_prepaint(
                            ScrollNodeId::of_token(&sticky),
                            None,
                            Rc::new(|change| Point::default() - change),
                            |_| {},
                        );
                        window.next_frame.scroll_node_stack = stack;
                    },
                );
            });
            let source = &window.next_frame.scroll_nodes.last().unwrap().source;
            handle.set_offset(point(px(-40.), px(-120.)));
            assert_eq!(source.offset(1.), point(px(-40.), px(120.)));
            handle.set_offset(point(px(-70.), px(-180.)));
            assert_eq!(source.offset(1.), point(px(-70.), px(180.)));
        })
        .unwrap();
}

#[crate::test]
fn implicit_follower_stops_at_nested_scrollport(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.invalidator.set_phase(DrawPhase::Prepaint);
            let (outer, inner) = (ScrollHandle::new(), ScrollHandle::new());
            for handle in [&outer, &inner] {
                handle.set_max_offset(point(px(1000.), px(1000.)));
            }
            let (projection, sticky) = (Rc::new(()), Rc::new(()));
            let clip = Bounds::new(Point::default(), size(px(100.), px(100.)));
            window.with_scroll_node_prepaint(&outer, clip, |window| {
                window.with_scroll_node_prepaint(&inner, clip, |window| {
                    window.with_scroll_follower_prepaint(
                        ScrollNodeId::of_token(&projection),
                        Some(&inner),
                        Rc::new(|change| point(-change.x * 2., px(0.))),
                        |window| {
                            window.with_scroll_follower_prepaint(
                                ScrollNodeId::of_token(&sticky),
                                None,
                                Rc::new(|change| Point::default() - change),
                                |_| {},
                            );
                        },
                    );
                });
            });
            let source = &window.next_frame.scroll_nodes.last().unwrap().source;
            outer.set_offset(point(px(0.), px(-240.)));
            assert_eq!(source.offset(1.), Point::default());
            inner.set_offset(point(px(-20.), px(-60.)));
            assert_eq!(source.offset(1.), point(px(-20.), px(60.)));
        })
        .unwrap();
}

#[crate::test]
fn implicit_follower_inherits_sticky_compensation(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.invalidator.set_phase(DrawPhase::Prepaint);
            let handle = ScrollHandle::new();
            handle.set_max_offset(point(px(1000.), px(1000.)));
            let (parent, child) = (Rc::new(()), Rc::new(()));
            let clip = Bounds::new(Point::default(), size(px(100.), px(100.)));
            window.with_scroll_node_prepaint(&handle, clip, |window| {
                window.with_scroll_follower_prepaint(
                    ScrollNodeId::of_token(&parent),
                    None,
                    Rc::new(|change| Point::default() - change),
                    |window| {
                        window.with_scroll_follower_prepaint(
                            ScrollNodeId::of_token(&child),
                            None,
                            Rc::new(|change| Point::default() - change),
                            |_| {},
                        );
                    },
                );
            });
            handle.set_offset(point(px(0.), px(-120.)));
            let source = &window.next_frame.scroll_nodes.last().unwrap().source;
            assert_eq!(source.offset(1.), Point::default());
        })
        .unwrap();
}

#[crate::test]
fn implicit_follower_stops_at_viewport(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.invalidator.set_phase(DrawPhase::Prepaint);
            let handle = ScrollHandle::new();
            handle.set_max_offset(point(px(1000.), px(1000.)));
            let (viewport, sticky) = (Rc::new(()), Rc::new(()));
            let clip = Bounds::new(Point::default(), size(px(100.), px(100.)));
            window.with_scroll_node_prepaint(&handle, clip, |window| {
                window.open_scroll_node(
                    ScrollNodeId::of_token(&viewport),
                    clip,
                    Point::default(),
                    NodeSource::Viewport { anchored: true },
                );
                window.with_scroll_follower_prepaint(
                    ScrollNodeId::of_token(&sticky),
                    None,
                    Rc::new(|change| Point::default() - change),
                    |_| {},
                );
                window.end_scroll_node_prepaint(Some(0));
            });
            handle.set_offset(point(px(0.), px(-120.)));
            let source = &window.next_frame.scroll_nodes.last().unwrap().source;
            assert_eq!(source.offset(1.), Point::default());
        })
        .unwrap();
}
