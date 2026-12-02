//! Tests of the far cull rule: which subtrees may be skipped far from the window.

use super::*;
use crate::style::computed::{ResetPositioned, ResetTransforms, StyleGroup};
use crate::style::values::value::Len;

fn el(c: Computed, children: Vec<Element>) -> Element {
    let kids = children.into_iter().map(Node::Element).collect();
    Element::synthetic("div", c, Default::default(), kids)
}

fn positioned(position: Position) -> Computed {
    Computed {
        reset_positioned: StyleGroup::new(ResetPositioned {
            position: Some(position),
            ..Default::default()
        }),
        ..Computed::default()
    }
}

#[test]
fn boxes_placed_outside_the_subtree_draw_it_whole() {
    let plain = el(Computed::default(), vec![el(Computed::default(), vec![])]);
    assert!(may_skip(&plain));
    assert!(may_skip(&el(positioned(Position::Relative), vec![])));
    let moved = Computed {
        reset_transforms: StyleGroup::new(ResetTransforms {
            translate: Some((Len::Px(1.), Len::Px(0.))),
            ..Default::default()
        }),
        ..Computed::default()
    };
    // Placed against a block above the subtree, or not by layout.
    for inner in [
        positioned(Position::Absolute),
        positioned(Position::Fixed),
        moved,
    ] {
        let mid = el(Computed::default(), vec![el(inner, vec![])]);
        assert!(!may_skip(&el(Computed::default(), vec![mid])));
    }
    // A sticky root moves with the scroll beyond its own place.
    assert!(!may_skip(&el(positioned(Position::Sticky), vec![])));
}

/// The self-link of a spec heading: an absolute box whose containing
/// block, the relative heading, lies in the subtree keeps to it; so does
/// a sticky box, held in its parent. A fixed box gets out of a relative
/// block but not out of one that contains fixed boxes.
#[test]
fn boxes_placed_against_a_block_in_the_subtree_keep_to_it() {
    let link = || el(positioned(Position::Absolute), vec![]);
    let heading = el(positioned(Position::Relative), vec![link()]);
    assert!(may_skip(&el(Computed::default(), vec![heading])));
    assert!(may_skip(&el(positioned(Position::Relative), vec![link()])));
    let sticky = el(
        Computed::default(),
        vec![el(positioned(Position::Sticky), vec![])],
    );
    assert!(may_skip(&el(Computed::default(), vec![sticky])));
    let fixed = || el(positioned(Position::Fixed), vec![]);
    let relative = el(positioned(Position::Relative), vec![fixed()]);
    assert!(!may_skip(&el(Computed::default(), vec![relative])));
    let mut contained = Computed::default();
    contained.reset_context.contain_paint = Some(true);
    assert!(may_skip(&el(
        Computed::default(),
        vec![el(contained, vec![fixed()])]
    )));
}

/// Review 1319, finding 1: the root climbs the same ladder as any box of
/// its subtree. A relative or absolute root holds its absolute boxes but
/// lets a fixed one out (a far `<section style=position:relative>` with a
/// fixed banner draws the banner); a root that contains fixed boxes holds
/// both; a plain root holds neither.
#[test]
fn the_root_keeps_what_its_own_kind_of_block_holds() {
    let fixed = || el(positioned(Position::Fixed), vec![]);
    let absolute = || el(positioned(Position::Absolute), vec![]);
    for root in [Position::Relative, Position::Absolute] {
        assert!(!may_skip(&el(positioned(root), vec![fixed()])), "{root:?}");
        let deep = el(Computed::default(), vec![fixed()]);
        assert!(
            !may_skip(&el(positioned(root), vec![deep])),
            "{root:?} deep"
        );
        assert!(
            may_skip(&el(positioned(root), vec![absolute()])),
            "{root:?}"
        );
    }
    let mut contained = Computed::default();
    contained.reset_context.contain_paint = Some(true);
    assert!(may_skip(&el(contained, vec![fixed(), absolute()])));
    assert!(!may_skip(&el(Computed::default(), vec![absolute()])));
    assert!(!may_skip(&el(Computed::default(), vec![fixed()])));
}

/// Review 1319, finding 8: nested blocks for absolute boxes (a page
/// wrapper and its relative rows) ask whether a fixed box gets out once
/// per list: the answer is kept with the children snapshot.
#[test]
fn a_fixed_box_getting_out_is_answered_once_per_list() {
    let row = || {
        el(
            positioned(Position::Relative),
            vec![el(Computed::default(), vec![])],
        )
    };
    let page = el(positioned(Position::Relative), vec![row(), row()]);
    assert!(may_skip(&page));
    let kept = |c: &Children| !c.positioned_fact(PositionedQuery::FixedAbove, |_| true);
    assert!(kept(&page.children), "the page's list keeps its answer");
    for row in page.children.iter() {
        let Node::Element(row) = row else { continue };
        assert!(kept(&row.children), "each row's list keeps its answer");
    }
}
