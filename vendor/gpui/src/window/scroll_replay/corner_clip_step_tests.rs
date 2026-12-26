//! KaminIDE patch: a scroll node's chain curve (`ScrollNodeRecord::curve`)
//! lands with its paint on every replay (review blockers 49-1 and 49-4): a
//! second step, a step after an in-place replay under another curve, and a
//! step in the frame the curve around the part changed all draw what a fresh
//! paint at the new offsets draws.

use super::corner_clip_tests::{Empty, curves, quad, rect, rounded};
use super::*;
use crate::{Edges, Overflow, ScrollHandle, TestAppContext};

type Records = (RetainedPrepaint, RetainedPaint);

fn next(window: &mut Window) {
    std::mem::swap(&mut window.rendered_frame, &mut window.next_frame);
    window.next_frame.clear();
}

/// The step of the records of the rendered frame to the handles' offsets now.
fn step(window: &mut Window, records: &Records) -> Records {
    let plan = window.plan_scrolled_replay(&records.0, &records.1, None).expect("replayed");
    window.invalidator.set_phase(DrawPhase::Prepaint);
    let prepaint = window.replay_retained_prepaint_scrolled(&records.0, &plan);
    window.invalidator.set_phase(DrawPhase::Paint);
    (prepaint, window.replay_retained_paint_scrolled(&records.1, &plan))
}

/// A page (node `page`, 200 tall) holding a rounded scroller (node
/// `scroller`, 40 down the page) holding a row, painted fresh at the
/// handles' offsets now.
fn page_frame(window: &mut Window, page: &ScrollHandle, scroller: &ScrollHandle) -> Records {
    let (outer, inner) = (ScrollNodeId::of(page), ScrollNodeId::of(scroller));
    let (dy, sy) = (page.offset().y.0, scroller.offset().y.0);
    window.invalidator.set_phase(DrawPhase::Prepaint);
    let (_, prepaint) = window.record_retained_prepaint(|window| {
        window.with_scroll_node_prepaint(page, rect(0., 0., 200., 200.), |window| {
            window.with_scroll_node_prepaint(scroller, rect(0., 40. + dy, 100., 50.), |_| {});
        });
    });
    window.invalidator.set_phase(DrawPhase::Paint);
    let style = rounded(Overflow::Hidden);
    let (_, paint) = window.record_retained_paint(|window| {
        window.with_scroll_node_paint(outer, |window| {
            window.with_child_style(&style, rect(0., 40. + dy, 100., 50.), |window| {
                window.with_scroll_node_paint(inner, |window| quad(window, 45. + dy + sy));
            });
        });
    });
    (prepaint, paint)
}

/// Two steps in a row, each replayed from the frame the last one replayed:
/// the second step of the page, or a step of the scroller after the page's,
/// draws the row through the scroller's curve where a fresh paint puts it.
#[crate::test]
fn a_second_step_draws_the_scroller_curve_where_a_fresh_paint_does(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.scroll_interest_margin = px(100.);
            for page_twice in [true, false] {
                let (page, scroller) = (ScrollHandle::new(), ScrollHandle::new());
                page.set_max_offset(point(px(0.), px(1000.)));
                scroller.set_max_offset(point(px(0.), px(1000.)));
                let first = page_frame(window, &page, &scroller);
                next(window);
                page.set_offset(point(px(0.), px(-10.)));
                let second = step(window, &first);
                next(window);
                match page_twice {
                    true => page.set_offset(point(px(0.), px(-20.))),
                    false => scroller.set_offset(point(px(0.), px(-5.))),
                }
                let _ = step(window, &second);
                let stepped = curves(window);
                window.next_frame.clear();
                let _ = page_frame(window, &page, &scroller);
                assert_eq!(stepped, curves(window), "page twice {page_twice}");
                window.next_frame.clear();
            }
        })
        .unwrap();
}

/// How the scroller part of `card_frame` is drawn.
enum Part<'a> {
    Fresh,
    /// Replayed in place.
    Place(&'a Records),
    /// Replayed with the scroller's step from the rendered frame.
    Step(&'a Records),
}

/// A rounded card (`card_height` tall, cutting the scroller's lower corners
/// while under 50) holding a rounded scroller part with its own records,
/// drawn as `part`. Returns the frame's records and the part's.
fn card_frame(window: &mut Window, handle: &ScrollHandle, card_height: f32, part: Part) -> (Records, Records) {
    let node = ScrollNodeId::of(handle);
    let shift = handle.offset().y.0;
    let plan = match &part {
        Part::Step(records) => Some(window.plan_scrolled_replay(&records.0, &records.1, None).expect("replayed")),
        _ => None,
    };
    window.invalidator.set_phase(DrawPhase::Prepaint);
    let mut inner = None;
    let (_, prepaint) = window.record_retained_prepaint(|window| {
        inner = Some(match (&part, &plan) {
            (Part::Place(records), _) => window.replay_retained_prepaint(&records.0),
            (Part::Step(records), Some(plan)) => window.replay_retained_prepaint_scrolled(&records.0, plan),
            _ => window.record_retained_prepaint(|window| window.with_scroll_node_prepaint(handle, rect(0., 0., 100., 50.), |_| {})).1,
        });
    });
    window.invalidator.set_phase(DrawPhase::Paint);
    let scroller = rounded(Overflow::Hidden);
    let mut card = rounded(Overflow::Hidden);
    card.border_widths = Edges::default();
    let mut painted = None;
    let (_, paint) = window.record_retained_paint(|window| {
        window.with_child_style(&card, rect(0., 0., 100., card_height), |window| {
            painted = Some(match (&part, &plan) {
                (Part::Place(records), _) => window.replay_retained_paint(&records.1),
                (Part::Step(records), Some(plan)) => window.replay_retained_paint_scrolled(&records.1, plan),
                _ => {
                    let row = |window: &mut Window| quad(window, 30. + shift);
                    let scrolled = |window: &mut Window| window.with_scroll_node_paint(node, row);
                    window.record_retained_paint(|window| window.with_child_style(&scroller, rect(0., 0., 100., 50.), scrolled)).1
                }
            });
        });
    });
    ((prepaint, paint), (inner.unwrap(), painted.unwrap()))
}

/// Blocker 49-1: the card grows and the scroller part replays in place
/// under its curve now; the next step of the scroller, replayed from that
/// frame, draws the row through the grown card's curve as a fresh paint.
#[crate::test]
fn a_step_after_an_in_place_replay_under_another_curve_keeps_that_curve(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.scroll_interest_margin = px(100.);
            let handle = ScrollHandle::new();
            handle.set_max_offset(point(px(0.), px(1000.)));
            let (_, part) = card_frame(window, &handle, 40., Part::Fresh);
            next(window);
            let (frame, _) = card_frame(window, &handle, 60., Part::Place(&part));
            next(window);
            handle.set_offset(point(px(0.), px(-10.)));
            let _ = step(window, &frame);
            let stepped = curves(window);
            window.next_frame.clear();
            let _ = card_frame(window, &handle, 60., Part::Fresh);
            assert_eq!(stepped, curves(window), "the step after the replay in the grown card");
            window.next_frame.clear();
        })
        .unwrap();
}

/// Blocker 49-4: the card grows in the frame the scroller steps; the part
/// replayed scrolled lands under the grown card's curve, as a fresh paint.
#[crate::test]
fn a_part_stepped_in_the_frame_its_place_changed_lands_under_the_new_curve(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.scroll_interest_margin = px(100.);
            let handle = ScrollHandle::new();
            handle.set_max_offset(point(px(0.), px(1000.)));
            let (_, part) = card_frame(window, &handle, 40., Part::Fresh);
            next(window);
            handle.set_offset(point(px(0.), px(-10.)));
            let _ = card_frame(window, &handle, 60., Part::Step(&part));
            let stepped = curves(window);
            window.next_frame.clear();
            let _ = card_frame(window, &handle, 60., Part::Fresh);
            assert_eq!(stepped, curves(window), "the part stepped in the grown card");
            window.next_frame.clear();
        })
        .unwrap();
}

/// A part moved elsewhere (`replay_retained_paint_moved`) keeps its
/// primitives unmarked: the next step of a node in it is built, not
/// replayed with the curve of where it was.
#[crate::test]
fn a_step_after_a_moved_replay_is_built(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.scroll_interest_margin = px(100.);
            let handle = ScrollHandle::new();
            handle.set_max_offset(point(px(0.), px(1000.)));
            let (_, part) = card_frame(window, &handle, 40., Part::Fresh);
            next(window);
            let offset = point(px(0.), px(4.));
            window.invalidator.set_phase(DrawPhase::Prepaint);
            let prepaint = window.replay_retained_prepaint_moved(&part.0, offset);
            window.invalidator.set_phase(DrawPhase::Paint);
            let paint = window.replay_retained_paint_moved(&part.1, offset);
            next(window);
            handle.set_offset(point(px(0.), px(-10.)));
            assert!(window.plan_scrolled_replay(&prepaint, &paint, None).is_none(), "the moved part is built");
            window.next_frame.clear();
        })
        .unwrap();
}
