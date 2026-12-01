//! KaminIDE patch: the rounded overflow clip (`Style::overflow_corner_clip`)
//! of a box reaches the primitives its children paint (`Window::corner_clip`)
//! and a scroll step keeps it where a fresh paint puts it.

use super::*;
use crate::scene::{PaintOperation, Primitive};
use crate::{AbsoluteLength, CornerClip, Corners, Edges, Overflow, Quad, ScrollHandle, Style, TestAppContext, div, px, size};

struct Empty;

impl Render for Empty {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
    }
}

fn rect(x: f32, y: f32, w: f32, h: f32) -> Bounds<Pixels> {
    Bounds::new(point(px(x), px(y)), size(px(w), px(h)))
}

/// A box clipping both axes with 10 px corners and 4 px left, 2 px top borders.
fn rounded(overflow_x: Overflow) -> Style {
    let mut style = Style::default();
    style.overflow = point(overflow_x, Overflow::Hidden);
    let r = AbsoluteLength::from(px(10.));
    style.corner_radii = Corners { top_left: r, top_right: r, bottom_right: r, bottom_left: r };
    style.border_widths = Edges { left: px(4.).into(), top: px(2.).into(), ..Default::default() };
    style
}

fn quad(window: &mut Window, y: f32) {
    let scale = window.scale_factor();
    let bounds = rect(0., y, 10., 10.).scale(scale);
    let content_mask = window.content_mask().scale(scale);
    window.insert_scene_primitive(Quad { bounds, content_mask, ..Default::default() });
}

/// The curves of the drawn quads, in paint order.
fn curves(window: &Window) -> Vec<CornerClip> {
    let quads = window.next_frame.scene.paint_operations.iter().filter_map(|operation| match operation {
        PaintOperation::Primitive(Primitive::Quad(quad)) => Some(quad.corner_clip),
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
/// scroller's box, curve and paint alike, and replays; the scroller's own
/// step leaves its curve where it is and paints it again.
#[crate::test]
fn a_rounded_scroller_moves_with_the_page_and_paints_its_own_step_again(cx: &mut TestAppContext) {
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
                let plan = window.plan_scrolled_replay(&prepaint, &paint, None);
                assert_eq!(plan.is_some(), page_step, "page step {page_step}");
                if let Some(plan) = plan {
                    window.invalidator.set_phase(DrawPhase::Prepaint);
                    window.replay_retained_prepaint_scrolled(&prepaint, &plan);
                    window.invalidator.set_phase(DrawPhase::Paint);
                    window.replay_retained_paint_scrolled(&paint, &plan);
                    let moved = before.moved(point(px(0.), px(-20.)).scale(window.scale_factor()));
                    assert_eq!(curves(window), vec![moved], "the scroller's curve moves with the page");
                }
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

/// A scroller inside a rounded box: the box's curve stays put while the
/// scroller's paint moves, so a step paints the node again. A rounded box
/// inside the scroller moves with it: the step replays its paint moved,
/// curve and all, as a fresh paint at the new offset.
#[crate::test]
fn a_curve_outside_the_scroll_node_paints_a_step_again(cx: &mut TestAppContext) {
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
                            window.with_scroll_node_paint(node, |window| quad(window, 10.));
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
                let plan = window.plan_scrolled_replay(&prepaint, &paint, None);
                assert_eq!(plan.is_none(), outside, "outside {outside}");
                if let Some(plan) = plan {
                    window.invalidator.set_phase(DrawPhase::Prepaint);
                    window.replay_retained_prepaint_scrolled(&prepaint, &plan);
                    window.invalidator.set_phase(DrawPhase::Paint);
                    window.replay_retained_paint_scrolled(&paint, &plan);
                    let moved = before.moved(point(px(0.), px(-20.)).scale(window.scale_factor()));
                    assert_eq!(curves(window), vec![moved], "the inner box's curve moves with it");
                }
                window.next_frame.clear();
            }
        })
        .unwrap();
}
