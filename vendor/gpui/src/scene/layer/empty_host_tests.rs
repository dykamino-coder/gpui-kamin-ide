//! A placement can cull every command while leaving the host's area visible.

use super::order_tests::{env, quad, rect};
use super::{Placed, PlacedMap, RecordRuns, RunPainter};
use crate::{Scene, hsla};

#[test]
fn a_host_keeps_its_place_when_all_its_source_commands_are_culled() {
    let area = rect(0., 0., 100., 20.);
    let mut source = Scene::default();
    let mut host = env();
    host.painter = RunPainter::Host([0; 6]);
    assert!(source.open_box(1, area, host));
    source.insert_primitive(quad(area, hsla(0., 1., 0.5, 1.)));
    let run = source.close_box().unwrap();
    assert!(!run.ops.is_empty());
    let mut map = Some(PlacedMap::new(
        Some(Placed {
            clip: Some(area),
            ..Placed::default()
        }),
        0,
    ));
    for _ in run.ops.clone() {
        PlacedMap::skip(&mut map);
    }
    let source = RecordRuns {
        boxes: vec![run],
        ..RecordRuns::default()
    };
    let carried = source.carry(&map.unwrap(), &Scene::default());
    assert_eq!(
        carried.boxes.len(),
        1,
        "later decoration needs the visible host's empty place"
    );
    assert!(carried.boxes[0].ops.is_empty());
    assert!(carried.unheld.is_empty());
}

#[test]
fn freezing_a_segment_keeps_an_empty_host_at_its_own_route() {
    use crate::scene::segments::Tag;
    use crate::{PaintSegment, PaintSegmentId, point, px, size};
    use std::rc::Rc;
    let route = PaintSegment {
        id: PaintSegmentId(7),
        ordinal: 0,
        source: point(px(0.), px(0.)),
        destination: point(px(40.), px(0.)),
    };
    let tag = Tag {
        routes: Rc::from([route]),
        scopes: Rc::from([route]),
        clips: None,
        slices: Rc::from([]),
    };
    let mut outer = Scene::default();
    outer.begin_segments(Rc::new(move || tag.clone()));
    let mut source = Scene::default();
    let mut host = env();
    host.painter = RunPainter::Host([0; 6]);
    assert!(source.open_box(1, rect(0., 0., 100., 20.), host));
    let run = source.close_box().unwrap();
    assert!(run.ops.is_empty());
    source.book.record_runs = Some(Box::new(RecordRuns {
        boxes: vec![run],
        ..RecordRuns::default()
    }));
    source.bind_record_segments(&outer);
    let segment = source.freeze_segment(
        route.id,
        1.,
        crate::Bounds::new(point(px(0.), px(0.)), size(px(100.), px(20.))),
    );
    let kept = segment.book.record_runs.as_ref().unwrap();
    assert_eq!(
        kept.boxes.len(),
        1,
        "a host needs its own route even without primitive tags"
    );
    assert_eq!(kept.boxes[0].area, rect(40., 0., 100., 20.));
    assert!(kept.boxes[0].ops.is_empty());
    assert!(kept.unheld.is_empty());
}
