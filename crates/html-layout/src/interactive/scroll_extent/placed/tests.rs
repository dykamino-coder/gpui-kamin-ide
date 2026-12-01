//! Drive real prepaint and retained replay, including metadata rollback.
use super::*;
use crate::hooks::{Hooks, IntoHooked};
use gpui::{
    App, Context, IntoElement, LayoutId, Render, TestAppContext, VisualTestContext, point, px, size,
};
use std::cell::RefCell;

/// What the probe runs at its prepaint, with its own layout node.
type OnPrepaint = Rc<dyn Fn(&mut Window, LayoutId)>;

#[derive(Clone)]
struct Probe(OnPrepaint);
impl Render for Probe {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        self.clone().into_hooked()
    }
}
impl Hooks for Probe {
    type Layout = LayoutId;
    type Prepaint = ();
    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, LayoutId) {
        let id = window.request_layout(gpui::Style::default(), None, cx);
        (id, id)
    }
    fn prepaint(&mut self, _: Bounds<Pixels>, id: &mut LayoutId, window: &mut Window, _: &mut App) {
        (self.0)(window, *id);
    }
    fn paint(
        &mut self,
        _: Bounds<Pixels>,
        _: &mut LayoutId,
        _: &mut (),
        _: &mut Window,
        _: &mut App,
    ) {
    }
}
fn open(cx: &mut TestAppContext, f: impl Fn(&mut Window) + 'static) -> &mut VisualTestContext {
    cx.add_window_view(|_, _| Probe(Rc::new(move |w, _| f(w))))
        .1
}
fn draw(cx: &mut VisualTestContext) {
    cx.update(|window, cx| {
        window.refresh();
        window.draw(cx).clear(cx);
    });
}
fn rect(x: f32, y: f32) -> Bounds<Pixels> {
    Bounds::new(point(px(x), px(y)), size(px(500.), px(400.)))
}

#[gpui::test]
fn placed_prepaint_rebuilds_are_bounded_and_removal_clears(cx: &mut TestAppContext) {
    let frame = Frame::default();
    let iteration = Rc::new(Cell::new(1));
    let (f, i) = (frame.clone(), iteration.clone());
    let vcx = open(cx, move |window| {
        within(&f, Point::default(), Point::default(), window, |window| {
            if i.get() != 0 {
                report(window, i.get(), rect(0., 0.));
            }
        });
    });
    for n in 1..=32 {
        iteration.set(n);
        draw(vcx);
        assert_eq!(frame.placed.borrow().rects.len(), 1, "rebuild {n}");
    }
    iteration.set(0);
    draw(vcx);
    assert!(
        frame.placed.borrow().rects.is_empty(),
        "removed node survived"
    );
}

#[gpui::test]
fn placed_prepaint_two_fragments_of_one_node_survive(cx: &mut TestAppContext) {
    let frame = Frame::default();
    let f = frame.clone();
    let vcx = open(cx, move |window| {
        within(&f, Point::default(), Point::default(), window, |window| {
            report(window, 17, rect(-300., 0.));
            report(window, 17, rect(300., 0.));
        });
    });
    for _ in 0..3 {
        draw(vcx);
        let set = frame.placed.borrow();
        assert_eq!(set.rects.len(), 2);
        assert_eq!(set.rects[&(17, 0)], rect(-300., 0.));
        assert_eq!(set.rects[&(17, 1)], rect(300., 0.));
    }
}

#[gpui::test]
fn placed_prepaint_cached_child_reports_to_current_receiver(cx: &mut TestAppContext) {
    let active = Rc::new(RefCell::new(Frame::default()));
    active.borrow().root.set(Some(1));
    let (a, s) = (active.clone(), Rc::new(RefCell::new(None)));
    let vcx = open(cx, move |window| {
        within(
            &a.borrow(),
            Point::default(),
            Point::default(),
            window,
            |window| {
                let record = s.borrow_mut().take();
                *s.borrow_mut() = Some(match record {
                    Some(record) => window.replay_retained_prepaint(&record),
                    None => {
                        window
                            .record_retained_prepaint(|window| report(window, 7, rect(20., 30.)))
                            .1
                    }
                });
            },
        );
    });
    draw(vcx);
    let replacement = Frame::default();
    replacement.root.set(Some(1));
    *active.borrow_mut() = replacement.clone();
    draw(vcx);
    assert_eq!(replacement.placed.borrow().rects[&(7, 0)], rect(20., 30.));
}

#[gpui::test]
fn placed_prepaint_cached_inner_is_local_when_outer_scrolls(cx: &mut TestAppContext) {
    for (delta, reversed) in [
        (point(px(0.), px(-120.)), [false, false]),
        (point(px(120.), px(0.)), [true, false]),
        (point(px(120.), px(0.)), [true, false]),
    ] {
        cached_inner(&mut cx.clone(), delta, reversed);
    }
}

fn cached_inner(cx: &mut TestAppContext, delta: Point<Pixels>, reversed: [bool; 2]) {
    let inner = Frame::default();
    inner.root.set(Some(2));
    let outer = Frame::default();
    outer.root.set(Some(1));
    let offset = Rc::new(Cell::new(Point::default()));
    let (f, s, by) = (inner.clone(), Rc::new(RefCell::new(None)), offset.clone());
    let vcx = open(cx, move |window| {
        within(
            &outer,
            Point::default(),
            Point::default(),
            window,
            |window| {
                let record = s.borrow_mut().take();
                *s.borrow_mut() = Some(match record {
                    Some(record) => window.replay_retained_prepaint(&record),
                    None => {
                        window
                            .record_retained_prepaint(|window| {
                                within(
                                    &f,
                                    point(px(-11.), px(-19.)),
                                    point(px(90.), px(80.)) + by.get(),
                                    window,
                                    |window| {
                                        report(
                                            window,
                                            7,
                                            Bounds {
                                                origin: point(px(99.), px(91.)) + by.get(),
                                                ..rect(0., 0.)
                                            },
                                        );
                                    },
                                );
                            })
                            .1
                    }
                });
            },
        );
    });
    draw(vcx);
    let extent = |origin| inner.placed_overflow(origin, [300., 200.], [0.; 4], reversed);
    let initial = extent(point(px(90.), px(80.)));
    offset.set(delta);
    draw(vcx);
    assert_eq!(inner.placed.borrow().rects[&(7, 0)], rect(20., 30.));
    assert_eq!(extent(point(px(90.), px(80.)) + delta), initial);
}

#[gpui::test]
fn placed_prepaint_rollback_removes_abandoned_fragments(cx: &mut TestAppContext) {
    let frame = Frame::default();
    let f = frame.clone();
    let vcx = open(cx, move |window| {
        within(&f, Point::default(), Point::default(), window, |window| {
            report(window, 7, rect(0., 0.));
            let _: Result<(), ()> = window.transact(|window| {
                report(window, 7, rect(900., 900.));
                Err(())
            });
        });
    });
    draw(vcx);
    assert_eq!(frame.placed.borrow().rects.len(), 1);
    assert_eq!(frame.placed.borrow().rects[&(7, 0)], rect(0., 0.));
}

#[gpui::test]
fn placed_prepaint_removal_clears_without_replacing_frame(cx: &mut TestAppContext) {
    let frame = Frame::default();
    let present = Rc::new(Cell::new(true));
    let (f, p) = (frame.clone(), present.clone());
    let vcx = open(cx, move |window| {
        within(&f, Point::default(), Point::default(), window, |window| {
            if p.get() {
                report(window, 7, rect(900., 900.));
            }
            report(window, 8, rect(0., 0.));
        });
    });
    draw(vcx);
    present.set(false);
    draw(vcx);
    assert_eq!(frame.placed.borrow().rects.len(), 1);
    assert!(frame.placed.borrow().rects.contains_key(&(8, 0)));
}

mod far;
