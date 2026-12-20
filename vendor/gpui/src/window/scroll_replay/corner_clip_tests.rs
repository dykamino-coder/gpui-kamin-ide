//! KaminIDE patch: the rounded overflow clip (`Style::overflow_corner_clip`)
//! of a box reaches the primitives its children paint (`Window::corner_clip`)
//! and a scroll step keeps it where a fresh paint puts it.

use super::*;
use crate::scene::{PaintOperation, Primitive};
use crate::{AbsoluteLength, CornerClip, Corners, Edges, Overflow, Quad, ScrollHandle, Style, TestAppContext, div, px, size};

pub(super) struct Empty;

impl Render for Empty {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

pub(super) fn rect(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
    Bounds::new(point(px(x), px(y)), size(px(w), px(h)))
}

/// A box clipping both axes with 10 px corners and 4 px left, 2 px top borders.
pub(super) fn rounded(overflow_x: Overflow) -> Style {
    let mut style = Style::default();
    style.overflow = point(overflow_x, Overflow::Hidden);
    let r = AbsoluteLength::from(px(10.));
    style.corner_radii = Corners { top_left: r, top_right: r, bottom_right: r, bottom_left: r };
    style.border_widths = Edges { left: px(4.).into(), top: px(2.).into(), ..Default::default() };
    style
}

pub(super) fn quad(window: &mut Window, y: f32) {
    let scale = window.scale_factor();
    let bounds = rect(0., y, 10., 10.).scale(scale);
    let content_mask = window.content_mask().scale(scale);
    window.insert_scene_primitive(Quad { bounds, content_mask, ..Default::default() });
}

/// The curves of the drawn quads, in paint order.
pub(super) fn curves(window: &Window) -> Vec<CornerClip> {
    let quads = window.next_frame.scene.paint_operations.iter().filter_map(|operation| match operation {
        PaintOperation::Primitive(Primitive::Quad(quad)) => Some(quad.corner_clip.clip()),
        _ => None,
    });
    quads.collect()
}

/// The padding edge rounded by each corner's radii less the border on the
/// same axis (css-backgrounds-3 §corner-shaping); a clip of one axis has no
/// corners (css-overflow-3 §corner-clipping).
#[test]
fn the_clip_edge_is_the_padding_edge_with_the_inner_radii_per_axis() {
    let (edge, rx, ry) = rounded(Overflow::Hidden).overflow_corner_clip(rect(0., 0., 100., 50.), px(16.)).unwrap();
    assert_eq!(edge, rect(4., 2., 96., 48.));
    assert_eq!(rx, [6., 10., 10., 6.], "left corners lose the left border");
    assert_eq!(ry, [8., 8., 10., 10.], "top corners lose the top border");
    assert_eq!(rounded(Overflow::Visible).overflow_corner_clip(rect(0., 0., 100., 50.), px(16.)), None);
    let mut square = rounded(Overflow::Hidden);
    square.corner_radii = Corners::default();
    assert_eq!(square.overflow_corner_clip(rect(0., 0., 100., 50.), px(16.)), None);
}

/// The curve of a scroll container lies on the padding edge whatever its
/// clip rectangle leaves out: a scrollbar's gutter and a line clamp's reach
/// move the rectangle, not the curve or its radii (css-overflow-3
/// Overview.bs:511-516; Blink paint_property_tree_builder.cc:3116-3134).
/// `overflow: clip` rounds its outset edge as a shadow spread: a square
/// corner stays square (Overview.bs:614-620).
#[crate::test]
fn the_curve_ignores_the_gutter_and_the_clamp_and_spreads_the_clip_margin(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            let bounds = rect(0., 0., 100., 50.);
            for offset in [[0., -15., 0., 0.], [0., 0., 8., 0.]] {
                let mut style = rounded(Overflow::Hidden);
                style.overflow_clip_offset = Some(offset);
                let (edge, rx, ry) = style.overflow_corner_clip(bounds, px(16.)).unwrap();
                assert_eq!((edge, rx, ry), (rect(4., 2., 96., 48.), [6., 10., 10., 6.], [8., 8., 10., 10.]), "{offset:?}");
            }
            // The gutter: the mask stops at it, the curve's rectangle does not.
            window.invalidator.set_phase(DrawPhase::Paint);
            let mut scroller = rounded(Overflow::Hidden);
            scroller.overflow_clip_offset = Some([0., -15., 0., 0.]);
            window.with_child_style(&scroller, bounds, |window| quad(window, 10.));
            let scale = window.scale_factor();
            assert_eq!(curves(window)[0].bounds, rect(4., 2., 96., 48.).scale(scale));
            assert_eq!(curves(window)[0].radii_x[1], 10. * scale, "the bar does not shrink the radius");
            // `overflow: clip` with a 10 px margin past the padding edge.
            let mut clip = rounded(Overflow::Clip);
            clip.overflow.y = Overflow::Clip;
            let r = AbsoluteLength::from(px(20.));
            clip.corner_radii = Corners { top_left: AbsoluteLength::from(px(0.)), top_right: r, bottom_right: r, bottom_left: r };
            clip.border_widths = Edges::default();
            clip.overflow_clip_offset = Some([10.; 4]);
            let (edge, rx, ry) = clip.overflow_corner_clip(bounds, px(16.)).unwrap();
            assert_eq!(edge, rect(-10., -10., 120., 70.));
            assert_eq!((rx[0], ry[0]), (0., 0.), "a square corner stays square");
            assert_eq!((rx[1], ry[1]), (30., 30.), "a radius past the outset grows by it");
        })
        .unwrap();
}

/// The children of a rounded box paint through its curve; what paints after
/// it does not.
#[crate::test]
fn the_children_of_a_rounded_box_carry_its_curve(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.invalidator.set_phase(DrawPhase::Paint);
            window.with_child_style(&rounded(Overflow::Hidden), rect(0., 0., 100., 50.), |window| quad(window, 10.));
            quad(window, 60.);
            let scale = window.scale_factor();
            let curves = curves(window);
            assert_eq!(curves[0].bounds, rect(4., 2., 96., 48.).scale(scale));
            assert_eq!(curves[0].radii_x, [6., 10., 10., 6.].map(|r| r * scale));
            assert!(curves[1].is_none(), "after the box");
        })
        .unwrap();
}

/// A rounded scroller inside a scrolling page: the page's step moves the
/// scroller's box, curve and paint alike; the scroller's own step moves its
/// paint under the curve, which stays (the node's chain curve). Both replay.
#[crate::test]
fn a_rounded_scroller_replays_the_page_step_and_its_own_step(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.scroll_interest_margin = px(100.);
            for page_step in [true, false] {
                let (page, scroller) = (ScrollHandle::new(), ScrollHandle::new());
                page.set_max_offset(point(px(0.), px(1000.)));
                scroller.set_max_offset(point(px(0.), px(1000.)));
                let (outer, inner) = (ScrollNodeId::of(&page), ScrollNodeId::of(&scroller));
                window.invalidator.set_phase(DrawPhase::Prepaint);
                let (_, prepaint) = window.record_retained_prepaint(|window| {
                    window.with_scroll_node_prepaint(&page, rect(0., 0., 200., 200.), |window| {
                        window.with_scroll_node_prepaint(&scroller, rect(0., 40., 100., 50.), |_| {});
                    });
                });
                window.invalidator.set_phase(DrawPhase::Paint);
                let style = rounded(Overflow::Hidden);
                let (_, paint) = window.record_retained_paint(|window| {
                    window.with_scroll_node_paint(outer, |window| {
                        window.with_child_style(&style, rect(0., 40., 100., 50.), |window| {
                            window.with_scroll_node_paint(inner, |window| quad(window, 60.));
                        });
                    });
                });
                let before = curves(window)[0];
                std::mem::swap(&mut window.rendered_frame, &mut window.next_frame);
                window.next_frame.clear();
                let handle = if page_step { &page } else { &scroller };
                handle.set_offset(point(px(0.), px(-20.)));
                let plan = window.plan_scrolled_replay(&prepaint, &paint, None).expect("replayed");
                window.invalidator.set_phase(DrawPhase::Prepaint);
                window.replay_retained_prepaint_scrolled(&prepaint, &plan);
                window.invalidator.set_phase(DrawPhase::Paint);
                window.replay_retained_paint_scrolled(&paint, &plan);
                let moved = before.moved(point(px(0.), px(-20.)).scale(window.scale_factor()));
                let expected = if page_step { moved } else { before };
                assert_eq!(curves(window), vec![expected], "page step {page_step}");
                window.next_frame.clear();
            }
        })
        .unwrap();
}

/// Rounded boxes nested in each other: the children carry one curve that
/// clips as both (`CornerClip::within`), and an inner box inside the outer
/// curve keeps its own.
#[crate::test]
fn nested_rounded_boxes_clip_their_children_by_both_curves(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.invalidator.set_phase(DrawPhase::Paint);
            let outer = rounded(Overflow::Hidden);
            let mut flush = rounded(Overflow::Hidden);
            let r = AbsoluteLength::from(px(2.));
            flush.corner_radii = Corners { top_left: r, top_right: r, bottom_right: r, bottom_left: r };
            flush.border_widths = Edges::default();
            window.with_child_style(&outer, rect(0., 0., 100., 50.), |window| {
                // Flush with the outer padding edge: the outer curve wins there.
                window.with_child_style(&flush, rect(4., 2., 96., 48.), |window| quad(window, 10.));
                // On the outer left side, away from its corners: its own curve.
                window.with_child_style(&flush, rect(4., 15., 20., 20.), |window| quad(window, 20.));
            });
            let scale = window.scale_factor();
            let curves = curves(window);
            assert_eq!(curves[0].bounds, rect(4., 2., 96., 48.).scale(scale));
            assert_eq!(curves[0].radii_x, [6., 10., 10., 6.].map(|r| r * scale));
            assert_eq!(curves.len(), 2);
            assert_eq!(curves[1].bounds, rect(4., 15., 20., 20.).scale(scale));
            assert_eq!(curves[1].radii_x, [2.; 4].map(|r| r * scale));
        })
        .unwrap();
}

/// A scroller inside a rounded box: the step replays, the box's curve
/// staying where it is while the scroller's paint moves. A rounded box
/// inside the scroller moves with it: the step replays its paint moved,
/// curve and all, as a fresh paint at the new offset.
#[crate::test]
fn a_scroll_step_keeps_the_curve_outside_the_node_and_moves_the_one_inside(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.scroll_interest_margin = px(100.);
            for outside in [true, false] {
                let handle = ScrollHandle::new();
                handle.set_max_offset(point(px(0.), px(1000.)));
                let node = ScrollNodeId::of(&handle);
                window.invalidator.set_phase(DrawPhase::Prepaint);
                let (_, prepaint) = window.record_retained_prepaint(|window| {
                    window.with_scroll_node_prepaint(&handle, rect(0., 0., 100., 50.), |_| {});
                });
                window.invalidator.set_phase(DrawPhase::Paint);
                let style = rounded(Overflow::Hidden);
                let (_, paint) = window.record_retained_paint(|window| {
                    if outside {
                        window.with_child_style(&style, rect(0., 0., 100., 50.), |window| {
                            window.with_scroll_node_paint(node, |window| quad(window, 20.));
                        });
                    } else {
                        window.with_scroll_node_paint(node, |window| {
                            // At 20 it stays inside the 50 px clip after the step.
                            window.with_child_style(&style, rect(0., 0., 100., 50.), |window| quad(window, 20.));
                        });
                    }
                });
                let before = curves(window)[0];
                std::mem::swap(&mut window.rendered_frame, &mut window.next_frame);
                window.next_frame.clear();
                handle.set_offset(point(px(0.), px(-20.)));
                let plan = window.plan_scrolled_replay(&prepaint, &paint, None).expect("replayed");
                window.invalidator.set_phase(DrawPhase::Prepaint);
                window.replay_retained_prepaint_scrolled(&prepaint, &plan);
                window.invalidator.set_phase(DrawPhase::Paint);
                window.replay_retained_paint_scrolled(&paint, &plan);
                let moved = before.moved(point(px(0.), px(-20.)).scale(window.scale_factor()));
                let expected = if outside { before } else { moved };
                assert_eq!(curves(window), vec![expected], "outside {outside}");
                window.next_frame.clear();
            }
        })
        .unwrap();
}

/// A rounded box around two nested scrollers: the curve is two nodes out,
/// and a step of either replays with it in place; a rounded box inside the
/// inner scroller, flush with the outer curve, keeps its own curve moved
/// within the outer one where it is then (`CornerClip::within`).
#[crate::test]
fn a_curve_two_nodes_out_stays_and_the_own_curve_moves_within_it(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.scroll_interest_margin = px(100.);
            for outer_step in [true, false] {
                let (a, b) = (ScrollHandle::new(), ScrollHandle::new());
                a.set_max_offset(point(px(0.), px(1000.)));
                b.set_max_offset(point(px(0.), px(1000.)));
                let (na, nb) = (ScrollNodeId::of(&a), ScrollNodeId::of(&b));
                window.invalidator.set_phase(DrawPhase::Prepaint);
                let (_, prepaint) = window.record_retained_prepaint(|window| {
                    window.with_scroll_node_prepaint(&a, rect(0., 0., 100., 50.), |window| {
                        window.with_scroll_node_prepaint(&b, rect(0., 0., 100., 50.), |_| {});
                    });
                });
                window.invalidator.set_phase(DrawPhase::Paint);
                let style = rounded(Overflow::Hidden);
                let mut card = rounded(Overflow::Hidden);
                card.border_widths = Edges::default();
                let (_, paint) = window.record_retained_paint(|window| {
                    window.with_child_style(&style, rect(0., 0., 100., 50.), |window| {
                        window.with_scroll_node_paint(na, |window| {
                            window.with_scroll_node_paint(nb, |window| {
                                quad(window, 10.);
                                window.with_child_style(&card, rect(4., 20., 30., 30.), |window| quad(window, 25.));
                            });
                        });
                    });
                });
                let before = curves(window);
                std::mem::swap(&mut window.rendered_frame, &mut window.next_frame);
                window.next_frame.clear();
                let handle = if outer_step { &a } else { &b };
                handle.set_offset(point(px(0.), px(-10.)));
                let plan = window.plan_scrolled_replay(&prepaint, &paint, None).expect("replayed");
                window.invalidator.set_phase(DrawPhase::Prepaint);
                window.replay_retained_prepaint_scrolled(&prepaint, &plan);
                window.invalidator.set_phase(DrawPhase::Paint);
                window.replay_retained_paint_scrolled(&paint, &plan);
                let scale = window.scale_factor();
                let container = before[0];
                let card = CornerClip {
                    bounds: rect(4., 10., 30., 30.).scale(scale),
                    radii_x: [10. * scale; 4],
                    radii_y: [10. * scale; 4],
                };
                assert_eq!(curves(window), vec![container, card.within(container).0], "outer step {outer_step}");
                window.next_frame.clear();
            }
        })
        .unwrap();
}

/// One frame of a rounded scroller (a 50 px box with 10 px corners) holding
/// a rounded card of `card_height` partly scrolled out past its top and left
/// padding edges, the card holding a row at `row_y`: painted fresh, or the
/// row's part `row` replayed in place. The whole frame is recorded for a
/// later step.
fn scroller_frame(
    window: &mut Window,
    handle: &ScrollHandle,
    card_height: f32,
    row_y: f32,
    row: Option<&RetainedPaint>,
) -> (RetainedPrepaint, RetainedPaint, Option<RetainedPaint>) {
    let node = ScrollNodeId::of(handle);
    let shift = handle.offset().y.0;
    window.invalidator.set_phase(DrawPhase::Prepaint);
    let (_, prepaint) = window.record_retained_prepaint(|window| {
        window.with_scroll_node_prepaint(handle, rect(0., 0., 100., 50.), |_| {});
    });
    window.invalidator.set_phase(DrawPhase::Paint);
    let scroller = rounded(Overflow::Hidden);
    let mut card = rounded(Overflow::Hidden);
    card.border_widths = Edges::default();
    let mut recorded = None;
    let (_, paint) = window.record_retained_paint(|window| {
        window.with_child_style(&scroller, rect(0., 0., 100., 50.), |window| {
            window.with_scroll_node_paint(node, |window| {
                window.with_child_style(&card, rect(0., -10. + shift, 80., card_height), |window| match row {
                    Some(row) => {
                        window.replay_retained_paint(row);
                    }
                    None => recorded = Some(window.record_retained_paint(|window| quad(window, row_y + shift)).1),
                });
            });
        });
    });
    (prepaint, paint, recorded)
}

/// Review blocker 46-1: a part replayed in place under a rounded scroller after the card
/// around it grew is drawn through the card's curve now, within the
/// scroller's, as a fresh paint is; then a step of the scroller replays it
/// where a fresh paint at the new offset puts it.
#[crate::test]
fn a_part_replayed_in_place_under_a_rounded_scroller_takes_the_grown_card_and_steps(cx: &mut TestAppContext) {
    let window = cx.add_window(|_, _| Empty);
    window
        .update(cx, |_, window, _| {
            window.scroll_interest_margin = px(100.);
            let handle = ScrollHandle::new();
            handle.set_max_offset(point(px(0.), px(1000.)));
            let next = |window: &mut Window| {
                std::mem::swap(&mut window.rendered_frame, &mut window.next_frame);
                window.next_frame.clear();
            };
            // Frame 1: the card 40 px tall, its top 12 px past the scroller's padding edge.
            let (_, _, row) = scroller_frame(window, &handle, 40., 18., None);
            let row = row.expect("the row's part");
            next(window);
            // Frame 2: the card grew; the row's part is replayed in place.
            let (prepaint, paint, _) = scroller_frame(window, &handle, 60., 18., Some(&row));
            let replayed = curves(window);
            assert_eq!(replayed.len(), 1, "the row is drawn");
            next(window);
            let _ = scroller_frame(window, &handle, 60., 18., None);
            assert_eq!(replayed, curves(window), "the row in the grown card, in place");
            window.next_frame.clear();
            // Frame 3: the scroller's step, from the frame that replayed the row.
            handle.set_offset(point(px(0.), px(-10.)));
            let plan = window.plan_scrolled_replay(&prepaint, &paint, None).expect("replayed");
            window.invalidator.set_phase(DrawPhase::Prepaint);
            window.replay_retained_prepaint_scrolled(&prepaint, &plan);
            window.invalidator.set_phase(DrawPhase::Paint);
            window.replay_retained_paint_scrolled(&paint, &plan);
            let stepped = curves(window);
            window.next_frame.clear();
            let _ = scroller_frame(window, &handle, 60., 18., None);
            assert_eq!(stepped, curves(window), "the step after the replay");
            window.next_frame.clear();
        })
        .unwrap();
}

// A paint record landing in a rounded box: `paint_record::corner_clip_tests`.
