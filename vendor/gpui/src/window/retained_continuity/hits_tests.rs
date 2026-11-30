//! A record owns the hit entries between its edges (`hits::Edge`), whether
//! its boxes paint commands or none, through every replay path and through
//! the continuity of a record copied with an ancestor.

use super::*;
use crate::{Corners, ScrollHandle, TestAppContext, div, px, size};

struct Empty;

impl Render for Empty {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

fn rect(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
    Bounds::new(point(px(x), px(y)), size(px(w), px(h)))
}

fn quad(window: &mut Window, y: f32) {
    window.paint_quad(crate::fill(rect(0., y, 10., 10.), crate::black()));
}

/// The entry of a box `key` at `(0, y)`, 10 px square.
fn hit(window: &mut Window, key: u64, y: f32) {
    window.record_hit(key, rect(0., y, 10., 10.), Corners::default(), None, false);
}

/// The key over `(5, y)` in key space `space` of the frame being painted.
fn key_at(window: &mut Window, x: f32, y: f32, space: u64) -> Option<u64> {
    window.element_at(point(px(x), px(y)), space).map(|t| t.key)
}

/// The frame painted becomes the rendered one.
fn next_frame(window: &mut Window) {
    window.next_frame.scene.hits.seal();
    std::mem::swap(&mut window.rendered_frame, &mut window.next_frame);
    window.next_frame.clear();
    window.frame_serial += 1;
}

/// A record whose last box paints no command (key 2 after the quad of key
/// 1), and a record of one box that paints none (key 3): replays clipped and
/// moved keep their entries, each replay from the copy before it.
#[crate::test]
fn clipped_and_moved_replays_keep_entries_of_boxes_without_commands(cx: &mut TestAppContext) {
    cx.add_window(|_, _| Empty).update(cx, |_, window, _| {
        window.invalidator.set_phase(DrawPhase::Paint);
        let (mut tail, mut bare) = window.with_hit_space(1, |window| {
            let tail = window.record_retained_paint(|window| {
                hit(window, 1, 0.);
                quad(window, 0.);
                hit(window, 2, 20.);
            });
            (tail.1, window.record_retained_paint(|window| hit(window, 3, 40.)).1)
        });
        for (step, (dx, x)) in [(0., 0.), (50., 50.), (0., 50.)].into_iter().enumerate() {
            next_frame(window);
            let offset = point(px(dx), px(0.));
            tail = if step == 1 { window.replay_retained_paint_moved(&tail, offset) } else { window.replay_retained_paint_clipped(&tail, offset) };
            bare = window.replay_retained_paint_clipped(&bare, offset);
            let keys = [0., 20., 40.].map(|y| key_at(window, x + 5., y + 5., 1));
            assert_eq!(keys, [Some(1), Some(2), Some(3)], "step {step}");
        }
    }).unwrap();
}

/// One record under a scroll node: `tail` paints key 1, a quad, then key 2
/// (no command); else only key 3.
fn scrolled_record(window: &mut Window, handle: &ScrollHandle, tail: bool) -> (RetainedPrepaint, RetainedPaint) {
    handle.set_max_offset(point(px(0.), px(10_000.)));
    window.invalidator.set_phase(DrawPhase::Prepaint);
    let (_, prepaint) = window.record_retained_prepaint(|window| window.with_scroll_node_prepaint(handle, rect(0., 0., 100., 100.), |_| {}));
    window.invalidator.set_phase(DrawPhase::Paint);
    let node = ScrollNodeId::of(handle);
    let (_, paint) = window.with_hit_space(1, |window| {
        window.record_retained_paint(|window| {
            window.with_scroll_node_paint(node, |window| match tail {
                true => {
                    hit(window, 1, 10.);
                    quad(window, 10.);
                    hit(window, 2, 30.);
                }
                false => hit(window, 3, 30.),
            })
        })
    });
    (prepaint, paint)
}

/// Scrolled replays keep the entry of a last box without commands and the
/// entry of a record without commands.
#[crate::test]
fn scrolled_replays_keep_entries_of_boxes_without_commands(cx: &mut TestAppContext) {
    for tail in [true, false] {
        cx.add_window(|_, _| Empty).update(cx, |_, window, _| {
            window.scroll_interest_margin = px(100.);
            let handle = ScrollHandle::new();
            let (mut prepaint, mut paint) = scrolled_record(window, &handle, tail);
            for y in [5., 10.] {
                next_frame(window);
                handle.set_offset(point(px(0.), px(-y)));
                let plan = window.plan_scrolled_replay(&prepaint, &paint, None).expect("a step inside the interest rect");
                window.invalidator.set_phase(DrawPhase::Prepaint);
                prepaint = window.replay_retained_prepaint_scrolled(&prepaint, &plan);
                window.invalidator.set_phase(DrawPhase::Paint);
                paint = window.replay_retained_paint_scrolled(&paint, &plan);
                let want = if tail { [Some(1), Some(2)] } else { [None, Some(3)] };
                assert_eq!([15., 35.].map(|at| key_at(window, 5., at - y, 1)), want, "tail {tail}, scrolled {y}");
            }
        }).unwrap();
    }
}

/// A record (key 5 after its quad: no command) inside an outer record: a
/// frame copies the outer one, carrying the inner record's ranges into the
/// copy; the next frame replays the inner record clipped from that copy.
#[crate::test]
fn a_nested_record_replays_clipped_from_its_ancestors_copy(cx: &mut TestAppContext) {
    cx.add_window(|_, _| Empty).update(cx, |_, window, _| {
        window.invalidator.set_phase(DrawPhase::Prepaint);
        let (mut inner_pre, outer_pre) = window.record_retained_prepaint(|window| window.record_retained_prepaint(|_| {}).1);
        window.invalidator.set_phase(DrawPhase::Paint);
        let (mut inner, outer) = window.with_hit_space(1, |window| {
            window.record_retained_paint(|window| {
                quad(window, 0.);
                window.record_retained_paint(|window| {
                    quad(window, 20.);
                    hit(window, 5, 40.);
                }).1
            })
        });
        let continuity = window.retain_continuity(&inner_pre, &inner);
        next_frame(window);
        window.invalidator.set_phase(DrawPhase::Prepaint);
        window.replay_retained_prepaint(&outer_pre);
        window.invalidator.set_phase(DrawPhase::Paint);
        window.replay_retained_paint(&outer);
        assert_eq!(key_at(window, 5., 45., 1), Some(5), "the ancestor's copy");
        next_frame(window);
        assert!(continuity.is_previous(window), "carried through the copy");
        continuity.restore(window, &mut inner_pre, &mut inner);
        window.replay_retained_paint_clipped(&inner, Point::default());
        assert_eq!(key_at(window, 5., 45., 1), Some(5), "the record replayed clipped from the copy");
    }).unwrap();
}

/// Records A and B of boxes without commands (keys 1 and 2) in spaces
/// `spaces[0]` and `spaces[2]`: a frame copies A, paints Y (key 3, space
/// `spaces[1]`) when `insert` (else Y painted only in the first frame), then
/// copies B. B is carried by its own copy only; the next frame restores and
/// replays B, which keeps its own entry.
fn neighbours(cx: &mut TestAppContext, insert: bool, spaces: [u64; 3]) {
    cx.add_window(|_, _| Empty).update(cx, |_, window, _| {
        let prepaint = |window: &mut Window| window.record_retained_prepaint(|_| {}).1;
        window.invalidator.set_phase(DrawPhase::Prepaint);
        let (pre_a, mut pre_b) = (prepaint(window), prepaint(window));
        window.invalidator.set_phase(DrawPhase::Paint);
        let a = window.with_hit_space(spaces[0], |window| window.record_retained_paint(|window| hit(window, 1, 0.)).1);
        if !insert {
            window.with_hit_space(spaces[1], |window| hit(window, 3, 20.));
        }
        let mut b = window.with_hit_space(spaces[2], |window| window.record_retained_paint(|window| hit(window, 2, 40.)).1);
        let continuity = window.retain_continuity(&pre_b, &b);
        next_frame(window);
        window.invalidator.set_phase(DrawPhase::Prepaint);
        window.replay_retained_prepaint(&pre_a);
        window.replay_retained_prepaint(&pre_b);
        window.invalidator.set_phase(DrawPhase::Paint);
        window.replay_retained_paint(&a);
        if insert {
            window.with_hit_space(spaces[1], |window| hit(window, 3, 20.));
        }
        window.replay_retained_paint(&b);
        next_frame(window);
        let what = format!("insert {insert}, spaces {spaces:?}");
        assert!(continuity.is_previous(window), "{what}: B's own copy carries it");
        continuity.restore(window, &mut pre_b, &mut b);
        window.invalidator.set_phase(DrawPhase::Paint);
        window.replay_retained_paint(&b);
        assert_eq!(key_at(window, 5., 45., spaces[2]), Some(2), "{what}: B's own entry");
        assert_eq!(key_at(window, 5., 25., spaces[1]), None, "{what}: not Y's");
    }).unwrap();
}

/// rev19 2: equal empty command ranges of two records are no containment.
#[crate::test]
fn a_neighbour_without_commands_continues_only_through_its_own_copy(cx: &mut TestAppContext) {
    for insert in [true, false] {
        neighbours(cx, insert, [1, 1, 1]);
        neighbours(cx, insert, [1, 1, 2]);
    }
}
