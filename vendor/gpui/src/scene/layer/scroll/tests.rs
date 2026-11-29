//! Exposed strips, later damage and shared scroll source regressions.

use super::*;
use crate::{ContentMask, PaintOperation, Quad, ScrollNodeId, point, size};

fn rect(y: f32, height: f32) -> Bounds<ScaledPixels> {
    Bounds::new(
        point(ScaledPixels(0.), ScaledPixels(y)),
        size(ScaledPixels(100.), ScaledPixels(height)),
    )
}

fn source() -> Scene {
    let mut scene = Scene::default();
    scene.scroll.open = Some((ScrollNodeId(1, 0), rect(0., 1000.)));
    for y in (0..10_000).step_by(20) {
        scene.insert_primitive(Quad {
            bounds: rect(y as f32, 10.),
            content_mask: ContentMask {
                bounds: rect(0., 10_000.),
            },
            background: crate::red().into(),
            ..Default::default()
        });
    }
    scene.scroll.open = None;
    scene.finish();
    scene
}

fn moved(source: &Scene, dy: f32) -> Scene {
    let mut scene = Scene::default();
    scene.replay_scrolled(
        0..source.paint_operations.len(),
        source,
        |_| (point(ScaledPixels(0.), ScaledPixels(dy)), rect(0., 1000.)),
        &mut [],
    );
    scene.finish();
    scene
}

#[test]
fn separated_damage_selects_only_strips_without_expanding_the_middle() {
    let frame = moved(&source(), -1.);
    let layer = frame.layer(0).expect("a scroll layer");
    assert!(layer.scene.ready.get().is_none());
    let strip = layer.scene_within(&[[0., 0., 100., 2.], [0., 980., 100., 982.]]);
    assert_eq!(strip.quads.len(), 2);
    assert!(
        layer.scene.ready.get().is_none(),
        "strip raster keeps the full scene lazy"
    );
    assert!(
        strip
            .quads
            .iter()
            .all(|q| q.content_mask.bounds == rect(0., 1000.)),
        "selection never cuts masks at strip edges"
    );
}

#[test]
fn a_later_larger_damage_cannot_reuse_an_incomplete_strip() {
    let frame = moved(&source(), -1.);
    let layer = frame.layer(0).unwrap();
    assert_eq!(layer.scene_within(&[[0., 0., 100., 2.]]).quads.len(), 1);
    assert_eq!(layer.scene_within(&[[0., 0., 100., 1000.]]).quads.len(), 51);
    assert!(layer.scene.ready.get().is_some());
}

#[test]
fn fractional_steps_share_the_original_source_without_expanding_commands() {
    let first = moved(&source(), -0.25);
    let second = moved(&first, -0.5);
    let a = first.layer(0).unwrap();
    let b = second.layer(0).unwrap();
    assert!(Rc::ptr_eq(
        &a.scroll_source().unwrap().run,
        &b.scroll_source().unwrap().run
    ));
    assert_eq!(b.scroll_source().unwrap().shift.y, ScaledPixels(-0.75));
    assert!(a.scene.ready.get().is_none() && b.scene.ready.get().is_none());
    assert_eq!(
        second.paint_operations.len(),
        2,
        "one retained placement regardless of the source length"
    );
    assert!(!b.samples_texture(&|_| true));
    assert_eq!(b.recorded_space(), None);
    assert!(
        b.scene.ready.get().is_none(),
        "texture inventory does not replay content"
    );
}

#[test]
fn scroll_layer_bounds_follow_its_ink_inside_the_viewport() {
    let mut source = Scene::default();
    source.scroll.open = Some((ScrollNodeId(1, 0), rect(0., 1000.)));
    for y in [10., 35.] {
        source.insert_primitive(Quad {
            bounds: rect(y, 25.),
            content_mask: ContentMask { bounds: rect(0., 1000.) },
            background: crate::red().into(),
            ..Default::default()
        });
    }
    source.scroll.open = None;
    source.finish();
    let frame = moved(&source, -20.);
    let layer = frame.layer(0).unwrap();
    assert_eq!(layer.bounds(), Some(rect(0., 41.)));
    assert_eq!(layer.scroll_source().unwrap().bounds(), rect(0., 41.));
    assert!(layer.scene.ready.get().is_none());
    assert_eq!(layer.scene_within(&[[0., 0., 100., 40.]]).quads.len(), 2);
}

#[test]
fn a_single_command_moves_directly_across_successive_frames() {
    let mut source = Scene::default();
    source.scroll.open = Some((ScrollNodeId(1, 0), rect(0., 1000.)));
    source.insert_primitive(Quad {
        bounds: rect(30., 20.),
        content_mask: ContentMask { bounds: rect(0., 1000.) },
        background: crate::red().into(),
        ..Default::default()
    });
    source.scroll.open = None;
    source.finish();
    let first = moved(&source, -0.25);
    let second = moved(&first, -0.5);
    assert_eq!(second.layer_count(), 0, "one command needs no offscreen surface");
    assert_eq!(second.quads.len(), 1);
    assert_eq!(crate::scene::placed_bounds(&second.quads[0].into()), rect(29.25, 20.));
}

#[test]
fn a_fractional_origin_moves_the_kept_pixels_and_rasters_only_the_exposed_band() {
    let mut old = moved(&source(), -0.25);
    old.note_frame_damage(&Scene::default(), 1, (100, 1000));
    // A live window presents and releases the frame before the next step.
    old.release_layers();
    let mut new = moved(&old, -1.);
    new.note_frame_damage_moved(&old, 2, (100, 1000), Some(Ok((0, -1))));
    let shift = new
        .frame_shift()
        .expect("shared scroll provenance proves a pixel transfer");
    assert_eq!(shift.redraw, vec![[0, 999, 100, 1]]);
    assert!(old.layer(0).unwrap().scene.ready.get().is_none());
    assert!(new.layer(0).unwrap().scene.ready.get().is_none());
}

#[test]
fn a_partial_run_inside_a_paint_layer_preserves_primitive_ties() {
    let mut source = Scene::default();
    source.push_layer(rect(0., 1000.));
    source.scroll.open = Some((ScrollNodeId(1, 0), rect(0., 1000.)));
    source.insert_primitive(Quad {
        bounds: rect(10., 50.),
        content_mask: ContentMask {
            bounds: rect(0., 1000.),
        },
        background: crate::red().into(),
        ..Default::default()
    });
    source.scroll.open = None;
    source.insert_primitive(Quad {
        bounds: rect(10., 50.),
        content_mask: ContentMask {
            bounds: rect(0., 1000.),
        },
        background: crate::blue().into(),
        ..Default::default()
    });
    source.pop_layer();
    source.finish();
    let replay = moved(&source, -1.);
    assert_eq!(
        replay.layer_count(),
        0,
        "a partial tied run stays in its paint layer"
    );
    assert_eq!(replay.quads.len(), 2);
    assert_eq!(replay.quads[0].background, crate::red().into());
    assert_eq!(replay.quads[1].background, crate::blue().into());
}

#[test]
fn an_exposed_strip_selects_a_layers_overflow_outside_its_ordering_box() {
    let mut source = Scene::default();
    source.scroll.open = Some((ScrollNodeId(1, 0), rect(0., 1000.)));
    source.push_layer(rect(0., 10.));
    for y in [100., 130.] {
        source.insert_primitive(Quad {
            bounds: rect(y, 20.),
            content_mask: ContentMask { bounds: rect(0., 1000.) },
            background: crate::red().into(),
            ..Default::default()
        });
    }
    source.pop_layer();
    source.scroll.open = None;
    source.finish();
    let frame = moved(&source, -100.);
    let layer = frame.layer(0).expect("the complete paint layer is retained");
    let strip = layer.scene_within(&[[0., 0., 100., 50.]]);
    assert_eq!(strip.quads.len(), 2, "overflow enters without the ordering box");
    for (quad, y) in strip.quads.iter().zip([0., 30.]) {
        let primitive = crate::scene::Primitive::Quad(quad.clone());
        assert_eq!(crate::scene::placed_bounds(&primitive), rect(y, 20.));
    }
    let mut sequence = Vec::new();
    crate::scene::snapshots::draw_sequence(&strip, &mut sequence);
    assert_eq!(sequence.len(), 2, "the wrapper preserves its own overflow");
    assert!(
        strip.paint_operations.iter().any(|op| matches!(op,
            PaintOperation::StartLayer(bounds, _) if *bounds == rect(0., 50.)
        )),
        "layer ordering includes all visible overflow"
    );
}
