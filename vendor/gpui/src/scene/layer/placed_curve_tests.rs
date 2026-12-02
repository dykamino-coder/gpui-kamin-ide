//! Scene layers: the curve node of a box run a paint record carries
//! (`BoxEnv::curve`, review blocker 49-5). A record placed by an offset in a
//! rounded place lands its commands moved under that place's curve; the
//! run, recorded again where it was placed (`place_run`), draws its new
//! commands through the curve the old ones landed under.

use super::order_tests::{env, quad, rect};
use super::{Placed, PlacedMap, place_run};
use crate::scene::{CornerClip, Curve, CurveId, CurveLanding, PaintOperation, Primitive};
use crate::{Scene, ScaledPixels, hsla, point};

fn rounded(x: f32, y: f32, w: f32, h: f32, r: f32) -> Curve {
    Curve::new(CornerClip { bounds: rect(x, y, w, h), radii_x: [r; 4], radii_y: [r; 4] })
}

/// The curve of the first quad `scene` draws.
fn quad_curve(scene: &Scene) -> CornerClip {
    let quad = scene.paint_operations.iter().find_map(|operation| match operation {
        PaintOperation::Primitive(Primitive::Quad(quad)) => Some(quad.corner_clip),
        _ => None,
    });
    quad.expect("a quad").clip()
}

#[test]
fn a_run_recorded_again_where_a_record_placed_it_keeps_the_curve_its_commands_landed_under() {
    let fill = hsla(0.6, 1., 0.5, 1.);
    // The record: box 1 painted inside a rounded card at its origin.
    let card = rounded(0., 0., 40., 40., 8.);
    let mut record = Scene { in_group: true, ..Scene::default() };
    record.book.record_runs = Some(Box::default());
    let mut run_env = env();
    run_env.curve = card.clone();
    assert!(record.open_box(1, rect(0., 0., 40., 40.), run_env));
    let mut drawn = quad(rect(5., 5., 30., 30.), fill);
    drawn.corner_clip = card.id();
    record.insert_primitive(drawn);
    let run = record.close_box().unwrap();
    record.book.record_runs.as_mut().unwrap().boxes.push(run);
    record.end_record_runs();
    record.finish();
    // Placed 60 right and 20 down, its card's corner on the corner of a
    // rounded place that cuts deeper there.
    let place = rounded(60., 20., 100., 100., 12.);
    let placed = Placed { offset: point(ScaledPixels(60.), ScaledPixels(20.)), clip: None };
    let mut page = Scene::default();
    page.scroll.place = Some(CurveLanding { from: CurveId::NONE, to: place.id(), level: None });
    page.book.placed_map = Some(PlacedMap::new(Some(placed), 0));
    assert!(page.replay_placed(&record, placed.offset, placed.clip));
    let map = page.book.placed_map.take().unwrap();
    let carried = record.book.record_runs.as_deref().unwrap().carry(&map, &page);
    page.scroll.place = None;
    let landed = quad_curve(&page);
    assert_ne!(landed, card.id().clip(), "the place shapes the card's corner");
    // Box 1 recorded again as `Window::rerecord_layer_box` does: painted in
    // the record's coordinates under its run's curve, placed as it was.
    let run = &carried.boxes[0];
    let mut again = Scene::default();
    assert!(again.open_box(1, run.area, run.env.clone()));
    let mut repainted = quad(rect(5., 5., 30., 30.), fill);
    repainted.corner_clip = run.env.curve.id();
    again.insert_primitive(repainted);
    again.close_box();
    let (again, _) = place_run(again, Vec::new(), run.placed.expect("placed"), &run.env).unwrap();
    assert_eq!(quad_curve(&again), landed, "the run draws through the curve its commands landed under");
}
