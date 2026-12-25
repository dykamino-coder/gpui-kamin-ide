use super::*;
use crate::{Bounds, Point, ScaledPixels, point, size};

fn rounded(x: f32, y: f32, w: f32, h: f32, r: f32) -> CornerClip {
    CornerClip { bounds: Bounds { origin: point(ScaledPixels(x), ScaledPixels(y)), size: size(ScaledPixels(w), ScaledPixels(h)) }, radii_x: [r; 4], radii_y: [r; 4] }
}

fn at(x: f32, y: f32) -> Point<ScaledPixels> {
    point(ScaledPixels(x), ScaledPixels(y))
}

/// One node per curve and chain; a child draws through both curves; a node
/// lives while held and its id is used again after.
#[test]
fn nodes_are_interned_resolved_through_their_chain_and_freed_when_let_go() {
    let (outer, card) = (rounded(0., 0., 200., 100., 16.), rounded(0., 0., 40., 40., 4.));
    let box_ = Curve::intern(outer, CurveId::NONE, None);
    let child = Curve::intern(card, box_.id(), None);
    assert_eq!(Curve::intern(card, box_.id(), None).id(), child.id(), "the same node");
    assert_eq!(child.id().clip(), card.within(outer).0);
    assert_eq!(Curve::intern(CornerClip::default(), box_.id(), None).id(), box_.id(), "no curve: the parent");
    let freed = child.id();
    drop(child);
    // The parent outlives the child; the child's slot is taken again.
    let other = Curve::intern(rounded(5., 5., 10., 10., 2.), box_.id(), None);
    assert_eq!(other.id(), freed);
    assert_eq!(box_.id().clip(), outer);
}

/// Landing: a chain moves whole; lands from its old place under a new one,
/// its own curves kept; a record's chain (from none) lands under the place,
/// its own level taking the one it lands at; a step keeps the node's own
/// curves and takes the chain's where it is now.
#[test]
fn a_chain_moves_lands_in_another_place_and_steps_under_its_node_chain() {
    let (place, grown) = (rounded(0., 0., 100., 50., 10.), rounded(0., 0., 100., 90., 10.));
    let place = Curve::intern(place, CurveId::NONE, None);
    let card = Curve::intern(rounded(0., 30., 80., 30., 8.), place.id(), None);
    let card_moved = moved(card.id(), at(0., 10.));
    assert_eq!(card_moved.clip(), rounded(0., 40., 80., 30., 8.).within(rounded(0., 10., 100., 50., 10.)).0);
    let grown = Curve::intern(grown, CurveId::NONE, None);
    let landed = rerooted(card.id(), place.id(), grown.id(), None);
    assert_eq!(landed.clip(), rounded(0., 30., 80., 30., 8.).within(grown.id().clip()).0, "the new place's corners");
    assert_eq!(rerooted(card.id(), grown.id(), place.id(), None), card.id(), "not in that place: as it is");
    assert_eq!(rerooted(place.id(), place.id(), place.id(), None), place.id());
    // A record's own curve under a place, at a node's level.
    let node = crate::ScrollNodeId(1, 2);
    let own = Curve::intern(rounded(5., 5., 20., 20., 4.), CurveId::NONE, None);
    let record = rerooted(own.id(), CurveId::NONE, place.id(), Some(node));
    assert_eq!(record.clip(), rounded(5., 5., 20., 20., 4.).within(place.id().clip()).0);
    // A step of `node`: its own curve moved, under the chain's curve now.
    let step = stepped(moved(record, at(0., -5.)), node, grown.id());
    assert_eq!(step.clip(), rounded(5., 0., 20., 20., 4.).within(grown.id().clip()).0);
    assert_eq!(stepped(place.id(), node, grown.id()), grown.id(), "a curve outside the node is the chain's");
    unpin();
}
