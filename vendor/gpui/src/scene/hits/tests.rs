use super::*;
use crate::{Bounds, Corners, ScaledPixels, point, size};
use std::rc::Rc;

fn rect(x: f32, y: f32, w: f32, h: f32) -> Bounds<ScaledPixels> {
    Bounds { origin: point(ScaledPixels(x), ScaledPixels(y)), size: size(ScaledPixels(w), ScaledPixels(h)) }
}

fn entry(owner: u64, r: Bounds<ScaledPixels>, at: u32) -> HitEntry {
    HitEntry { owner, rect: r, at, aux: 0 }
}

fn p(x: f32, y: f32) -> crate::Point<ScaledPixels> {
    point(ScaledPixels(x), ScaledPixels(y))
}

#[test]
fn the_index_finds_every_entry_holding_a_point_and_no_other() {
    let entries: Vec<_> = (0..1000).map(|i| entry(i, rect((i % 40) as f32 * 10., (i / 40) as f32 * 10., 15., 15.), i as u32)).collect();
    let index = index::Index::build(&entries);
    for q in [p(0., 0.), p(12., 12.), p(395., 245.), p(1000., 1000.)] {
        let mut found = Vec::new();
        index.containing(&entries, q, &mut found);
        found.sort_unstable();
        let want: Vec<u32> = entries.iter().enumerate().filter(|(_, e)| e.rect.contains(&q)).map(|(i, _)| i as u32).collect();
        assert_eq!(found, want, "at {q:?}");
    }
}

#[test]
fn a_rounded_corner_cuts_its_corner_only() {
    let r = rect(0., 0., 100., 100.);
    let radii = Corners { top_left: ScaledPixels(20.), top_right: ScaledPixels(0.), bottom_right: ScaledPixels(0.), bottom_left: ScaledPixels(0.) };
    assert!(!in_rounded(&r, &radii, p(2., 2.)));
    assert!(in_rounded(&r, &radii, p(20., 2.)));
    assert!(in_rounded(&r, &radii, p(98., 2.)));
    assert!(!in_rounded(&r, &radii, p(100., 50.)));
}

#[test]
fn a_copy_shares_the_list_and_writes_no_entry() {
    let mut painted = SceneHits::default();
    for i in 0..4 {
        painted.push(1, 1., entry(i, rect(i as f32 * 10., 0., 10., 10.), i as u32 * 2), None, None);
    }
    let list = painted.seal();
    let mut copy = SceneHits::default();
    copy.append_boxes(&painted, (0, 0)..(8, 0), 3, Place::default());
    let shared = copy.seal();
    let [chunk] = &shared.chunks[..] else { panic!("one chunk") };
    assert!(matches!(&chunk.source, ChunkSource::List(l) if Rc::ptr_eq(l, &list)));
    // Part of the commands: a range of the same leaf, still no entry copied.
    let mut part = SceneHits::default();
    part.append_boxes(&painted, (2, 0)..(6, 0), 0, Place::default());
    let part = part.seal();
    let [chunk] = &part.chunks[..] else { panic!("one chunk") };
    assert!(matches!(&chunk.source, ChunkSource::Leaf(_, r) if *r == (1..3)));
}

/// A scene of an entry of one box (key 9) and then the planes of one 3D
/// rendering context: key 1 with depth `z = a.0·x + a.1`, key 2 with `b`,
/// both over 0..100², both before command 1.
fn context(a: (f32, f32), b: (f32, f32)) -> SceneHits {
    let mut scene = SceneHits::default();
    scene.push(1, 1., entry(9, rect(0., 0., 100., 100.), 0), None, None);
    let seq = scene.next_seq();
    for (owner, (slope, z0)) in [(1, a), (2, b)] {
        let mut plane = SceneHits::default();
        plane.push(1, 1., entry(owner, rect(0., 0., 100., 100.), 0), None, None);
        let z = |x: f32| slope * x + z0;
        let corners = [[0., 0., z(0.)], [100., 0., z(100.)], [100., 100., z(100.)], [0., 100., z(0.)]];
        let mut depth = Depth::through(&corners).expect("a plane facing the viewer");
        depth.order = owner as u32;
        scene.append_plane(&plane.take(), 1, Place { depth: Some(depth), ..Place::default() }, seq);
    }
    scene.seal();
    scene
}

/// The key at `(x, 50)` of `scene`'s entries.
fn key_at(scene: &mut SceneHits, x: f32) -> Option<u64> {
    let list = scene.seal();
    query::element_at([(Path::default(), &*list)], &FrameNodes::default(), 1, p(x, 50.)).map(|t| t.key)
}

/// The planes of `source` without the entry before them, copied into a new
/// scene; then that copy after another entry (8), and its planes again
/// without the entries before them (a copy of a copy).
fn copies(source: &SceneHits) -> [SceneHits; 2] {
    let mut part = SceneHits::default();
    part.append_boxes(source, (1, 0)..(2, 0), 0, Place::default());
    let mut whole = SceneHits::default();
    whole.push(1, 1., entry(8, rect(0., 0., 100., 100.), 0), None, None);
    whole.append_boxes(source, (0, 0)..(2, 0), 1, Place::default());
    whole.seal();
    let mut again = SceneHits::default();
    again.append_boxes(&whole, (1, 1)..(2, 0), 0, Place::default());
    [part, again]
}

/// A part of a list keeps the order of its 3D context: the plane nearest at
/// the point wins, not the one copied last (rev19 1).
#[test]
fn a_partial_copy_keeps_the_depth_order_of_a_3d_context() {
    let mut source = context((0., 10.), (0., 5.));
    assert_eq!(key_at(&mut source, 50.), Some(1), "the source: the nearer plane");
    for (i, mut copy) in copies(&source).into_iter().enumerate() {
        assert_eq!(key_at(&mut copy, 50.), Some(1), "copy {i}: the nearer plane, not the later one");
    }
}

/// Planes that cross: each point keeps its own winner in every copy.
#[test]
fn crossing_planes_keep_both_winners_in_a_partial_copy() {
    let mut source = context((0.1, 0.), (-0.1, 10.));
    assert_eq!([key_at(&mut source, 20.), key_at(&mut source, 80.)], [Some(2), Some(1)], "the source");
    for (i, mut copy) in copies(&source).into_iter().enumerate() {
        assert_eq!([key_at(&mut copy, 20.), key_at(&mut copy, 80.)], [Some(2), Some(1)], "copy {i}");
    }
}

#[test]
fn the_frontmost_entry_wins_and_the_root_lies_under_the_bottom_layer() {
    let mut hits = SceneHits::default();
    hits.push(1, 1., HitEntry { owner: 1, rect: rect(0., 0., 100., 100.), at: 0, aux: ROOT }, None, None);
    hits.push(1, 1., entry(2, rect(0., 0., 50., 50.), 1), None, None);
    hits.push(1, 1., HitEntry { owner: 3, rect: rect(0., 0., 80., 80.), at: 2, aux: BOTTOM }, None, None);
    let list = hits.seal();
    let nodes = FrameNodes::default();
    let at = |x, y| query::element_at([(Default::default(), &*list)], &nodes, 1, p(x, y)).map(|t| t.key);
    assert_eq!(at(10., 10.), Some(2));
    assert_eq!(at(60., 60.), Some(3));
    assert_eq!(at(90., 90.), Some(1));
    assert_eq!(query::element_at([(Default::default(), &*list)], &nodes, 2, p(10., 10.)), None);
}

/// A live group is hit where its composite shows it: through the inverse
/// of its sampled transform, about where its entries lie after their scroll
/// shift (`live_group::projection` moves the transform with the box).
#[test]
fn a_live_group_is_hit_where_its_transform_shows_it() {
    let node = HitNode { id: crate::ScrollNodeId(1, 0), at: crate::point(crate::px(0.), crate::px(0.)) };
    let mut group = SceneHits::default();
    group.push(1, 1., entry(5, rect(10., 10., 10., 10.), 0), None, Some(node));
    let mut scene = SceneHits::default();
    let before = scene.pending();
    scene.append_list(&group.take(), 0, Place::default());
    scene.mark_live(before, 7);
    let list = scene.seal();
    // Scaled twice about the painted origin: the box shows at 20..40.
    let scaled = PlaneMap([0.5, 0., 0., 0., 0.5, 0., 0., 0., 1.]);
    let still = |y: f32| query::FrameNodes { nodes: vec![(node.id, crate::point(crate::px(0.), crate::px(y)), rect(0., 0., 1000., 1000.))], live: vec![(7, scaled)] };
    let at = |nodes: &FrameNodes, x, y| query::element_at([(Path::default(), &*list)], nodes, 1, p(x, y)).map(|t| t.key);
    let nodes = still(0.);
    assert_eq!(at(&nodes, 35., 35.), Some(5), "inside the shown box");
    assert_eq!(at(&nodes, 12., 12.), None, "where the box was painted");
    // Scrolled 30 px up: the scaled box moved with it, to 20..40 × -10..10.
    let nodes = still(-30.);
    assert_eq!(at(&nodes, 30., 0.), Some(5), "the scaled box, scrolled");
    assert_eq!(at(&nodes, 30., 30.), None, "the scale is about the scrolled box");
    // Shown untransformed (no map this frame): hit where painted.
    let plain = query::FrameNodes { live: Vec::new(), ..still(0.) };
    assert_eq!(at(&plain, 12., 12.), Some(5));
}