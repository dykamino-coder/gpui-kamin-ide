//! Scene layers: the curve node of a box run a paint record carries
//! (`BoxEnv::curve`, review blockers 49-5 and 50-1). A record placed by an offset in a
//! rounded place lands its commands moved under that place's curve; the
//! run, recorded again where it was placed (`place_run`), draws its new
//! commands through the curve the old ones landed under.

use super::order_tests::{env, quad, rect};
use super::{BoxRange, Placed, PlacedMap, RecordRuns, place_run};
use crate::scene::corner_clip::moved;
use crate::scene::{CornerClip, Curve, CurveId, CurveLanding, PaintGroup, PaintOperation, PaintSurface, Primitive};
use crate::{ContentMask, Scene, ScaledPixels, hsla, point};
use std::rc::Rc;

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

/// Review blocker 50-1: the same for a run inside a composition group (an
/// opacity box) of a record placed as one copy (`Window::place_record_copy`,
/// `RecordRuns::carry_grouped`), at no offset (as page records are placed)
/// and at an offset.
#[test]
fn a_grouped_run_recorded_again_where_a_record_copy_placed_it_keeps_the_curve_its_commands_landed_under() {
    let fill = hsla(0.6, 1., 0.5, 1.);
    let card = rounded(0., 0., 40., 40., 8.);
    let mut wrong = Vec::new();
    for (dx, dy) in [(0., 0.), (60., 20.)] {
        // The record: box 1 painted in group 0, inside a rounded card.
        let mut inner = Scene { in_group: true, ..Scene::default() };
        inner.book.group_runs = Some(Vec::new());
        let mut run_env = env();
        run_env.curve = card.clone();
        assert!(inner.open_box(1, rect(0., 0., 40., 40.), run_env));
        let mut drawn = quad(rect(5., 5., 30., 30.), fill);
        drawn.corner_clip = card.id();
        inner.insert_primitive(drawn);
        let run = inner.close_box().unwrap();
        inner.finish();
        let mut record = Scene::default();
        record.groups.push(PaintGroup { scene: Rc::new(inner), bounds: rect(0., 0., 40., 40.), ..Default::default() });
        let surface = PaintSurface {
            order: 0,
            bounds: rect(0., 0., 40., 40.),
            content_mask: ContentMask { bounds: rect(0., 0., 1000., 1000.) },
            corner_radii: Default::default(),
            blur_radius: 0.,
            group: 1,
            opacity: 0.5,
            color_matrix: None,
            fragment: 0,
        };
        record.insert_group_surface(surface, false);
        record.finish();
        let runs = RecordRuns { boxes: vec![BoxRange { group: Some(0), ..run }], ..RecordRuns::default() };
        // Copied where a rounded place cuts deeper at the card's corner.
        let offset = point(ScaledPixels(dx), ScaledPixels(dy));
        let place = rounded(dx, dy, 100., 100., 12.);
        let mut page = Scene::default();
        page.scroll.place = Some(CurveLanding { from: CurveId::NONE, to: place.id(), level: None });
        let mut copy = record.copy_record(offset, Some(rect(0., 0., 1000., 1000.)));
        page.land_group_curves(&mut copy);
        let landed = quad_curve(&copy.groups[0].scene);
        assert_ne!(landed, moved(card.id(), offset).clip(), "the place shapes the card's corner");
        let carried = runs.carry_grouped(&record, &copy, 0, offset, page.scroll.place);
        // Box 1 recorded again as `Window::rerecord_layer_group` does.
        let run = &carried.boxes[0];
        let mut again = Scene::default();
        assert!(again.open_box(1, run.area, run.env.clone()));
        let mut repainted = quad(rect(5., 5., 30., 30.), fill);
        repainted.corner_clip = run.env.curve.id();
        again.insert_primitive(repainted);
        again.close_box();
        let (again, _) = place_run(again, Vec::new(), run.placed.expect("placed"), &run.env).unwrap();
        if quad_curve(&again) != landed {
            wrong.push(format!("offset ({dx}, {dy}): {:?} instead of {landed:?}", quad_curve(&again)));
        }
    }
    assert!(wrong.is_empty(), "grouped runs without the curve of their place: {wrong:#?}");
}
