//! KaminIDE patch: paint that lands somewhere else than where it was painted
//! (a paint record placed by a plan, a retained subtree moved) is drawn
//! through the rounded clip of the boxes around where it lands
//! (`ScrollBook::place`), as a fresh paint there is, on every landing path.

use super::scroll_tests::{Empty, rect};
use super::*;
use crate::scene::{PaintOperation, Primitive};
use crate::{AbsoluteLength, CornerClip, Corners, Edges, Overflow, Quad, Style, TestAppContext};

/// A box clipping both axes with 10 px corners and 4 px left, 2 px top borders.
fn rounded() -> Style {
    let mut style = Style::default();
    style.overflow = point(Overflow::Hidden, Overflow::Hidden);
    let r = AbsoluteLength::from(px(10.));
    style.corner_radii = Corners { top_left: r, top_right: r, bottom_right: r, bottom_left: r };
    style.border_widths = Edges { left: px(4.).into(), top: px(2.).into(), ..Default::default() };
    style
}

fn quad(window: &mut Window, x: f32, y: f32) {
    let scale = window.scale_factor();
    let bounds = rect(x, y, 10., 10.).scale(scale);
    let content_mask = window.content_mask().scale(scale);
    window.insert_scene_primitive(Quad { bounds, content_mask, ..Default::default() });
}

/// The curves of the quads of `operations`, in paint order.
fn curves(operations: &[PaintOperation]) -> Vec<CornerClip> {
    let quads = operations.iter().filter_map(|operation| match operation {
        PaintOperation::Primitive(Primitive::Quad(quad)) => Some(quad.corner_clip),
        _ => None,
    });
    quads.collect()
}

/// How a record lands in the test (`land`).
#[derive(Clone, Copy, Debug)]
enum Landing {
    /// Shifted by the plan (`Scene::replay_shifted`).
    Shifted,
    /// Under a layer open where it lands: copied one command at a time.
    UnderLayer,
    /// Holding a composition group: copied with its group (`place_record_copy`).
    WithGroup,
}

/// Inside a rounded box nested in another, record a quad near the inner
/// box's corner and land it 40 px lower; paint a fresh quad where the copy
/// lands. The copy's curve and the fresh quad's curve, in that order.
fn land(window: &mut Window, cx: &mut App, landing: Landing) -> (CornerClip, CornerClip) {
    window.invalidator.set_phase(DrawPhase::Paint);
    let (outer, inner) = (rounded(), rounded());
    window.with_paint_pass(|window| {
        window.with_child_style(&outer, rect(0., 0., 200., 200.), |window| {
            window.with_child_style(&inner, rect(20., 20., 100., 150.), |window| {
                let clip = rect(0., 0., 200., 200.);
                let (_, record) = window.record_paint(clip, cx, |window, _| match landing {
                    Landing::WithGroup => {
                        window.paint_group(rect(0., 0., 200., 200.), Corners::default(), 0., 0.5, 0, &[], None, None, |window| quad(window, 25., 22.));
                    }
                    _ => quad(window, 25., 22.),
                }).unwrap();
                let place = |window: &mut Window| {
                    let placement = PaintPlacement { source: Point::default(), destination: point(px(0.), px(40.)), clip };
                    window.paint_plan(&PaintPlan::record(record.clone()), placement).unwrap();
                };
                match landing {
                    Landing::UnderLayer => window.paint_layer(rect(0., 0., 200., 200.), place),
                    _ => place(window),
                }
                quad(window, 25., 62.);
            });
        });
    });
    let scene = &window.next_frame.scene;
    let landed = match landing {
        Landing::WithGroup => curves(&scene.groups.last().expect("the copy's group").scene.paint_operations)[0],
        _ => curves(&scene.paint_operations)[0],
    };
    let fresh = *curves(&scene.paint_operations).last().unwrap();
    (landed, fresh)
}

/// Review rev44 Р3 (Б1): a record painted inside nested rounded boxes holds
/// none of their curves (`record_scene`); its copy, moved, is drawn through
/// the curve of where it lands, which a fresh paint there carries too.
#[crate::test]
fn a_record_lands_with_the_curve_of_its_place(cx: &mut TestAppContext) {
    cx.add_window(|_, _| Empty).update(cx, |_, window, cx| {
        let (landed, fresh) = land(window, cx, Landing::Shifted);
        assert!(!fresh.is_none());
        assert_eq!(landed, fresh, "the copy keeps the curve of where it was recorded");
    }).unwrap();
}

/// Review rev44 Р2: the same where the copy cannot be shifted as a whole
/// (a layer open where it lands) and where it holds a composition group:
/// every landing path draws it through the curve of its place.
#[crate::test]
fn a_record_copied_under_a_layer_or_with_a_group_lands_with_the_curve_of_its_place(cx: &mut TestAppContext) {
    let mut wrong = Vec::new();
    for landing in [Landing::UnderLayer, Landing::WithGroup] {
        cx.add_window(|_, _| Empty).update(cx, |_, window, cx| {
            let (landed, fresh) = land(window, cx, landing);
            assert!(!fresh.is_none());
            if landed != fresh {
                wrong.push(format!("{landing:?}: {landed:?} instead of {fresh:?}"));
            }
        }).unwrap();
    }
    assert!(wrong.is_empty(), "copies without the curve of their place: {wrong:#?}");
}

/// Review rev44 Р1: a retained subtree painted inside a rounded box, moved
/// inside it by a replay, is drawn through the box's curve where the box
/// is, not where the subtree was; a curve of its own moves with it.
#[crate::test]
fn a_moved_retained_subtree_lands_with_the_curve_of_its_place(cx: &mut TestAppContext) {
    cx.add_window(|_, _| Empty).update(cx, |_, window, _| {
        let (outer, mut card) = (rounded(), rounded());
        card.border_widths = Edges::default();
        let paint = |window: &mut Window, y: f32| {
            window.with_child_style(&card, rect(40., y, 40., 40.), |window| quad(window, 45., y + 15.));
            quad(window, 30., y + 20.);
        };
        window.invalidator.set_phase(DrawPhase::Prepaint);
        let (_, prepaint) = window.record_retained_prepaint(|_| {});
        window.invalidator.set_phase(DrawPhase::Paint);
        let (_, record) = window.with_child_style(&outer, rect(0., 0., 200., 200.), |window| {
            window.record_retained_paint(|window| paint(window, 5.))
        });
        assert!(window.retained_movable(&prepaint, &record), "away from the box's corners: movable");
        std::mem::swap(&mut window.rendered_frame, &mut window.next_frame);
        window.next_frame.clear();
        window.with_child_style(&outer, rect(0., 0., 200., 200.), |window| {
            window.replay_retained_paint_moved(&record, point(px(0.), px(60.)));
        });
        let replayed = curves(&window.next_frame.scene.paint_operations);
        window.next_frame.clear();
        window.with_child_style(&outer, rect(0., 0., 200., 200.), |window| paint(window, 65.));
        let fresh = curves(&window.next_frame.scene.paint_operations);
        assert_eq!(replayed, fresh, "the moved subtree carried the box's corners with it");
    }).unwrap();
}
