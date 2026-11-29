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
        index.containing(q, &mut found);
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
    copy.append_range(&painted, 0..8, 3, Place::default());
    let shared = copy.seal();
    let [chunk] = &shared.chunks[..] else { panic!("one chunk") };
    assert!(matches!(&chunk.source, ChunkSource::List(l) if Rc::ptr_eq(l, &list)));
    // Part of the commands: a range of the same leaf, still no entry copied.
    let mut part = SceneHits::default();
    part.append_range(&painted, 2..6, 0, Place::default());
    let part = part.seal();
    let [chunk] = &part.chunks[..] else { panic!("one chunk") };
    assert!(matches!(&chunk.source, ChunkSource::Leaf(_, r) if *r == (1..3)));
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
