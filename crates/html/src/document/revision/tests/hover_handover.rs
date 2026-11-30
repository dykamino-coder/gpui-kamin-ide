//! The hover handed between neighbours rebuilds only the boxes whose style
//! it changes: the subtree walks of the box executor enter each root under
//! the element states of the walk's side of the batch, so a root whose
//! ancestor changes its state (`.group:hover .item`) is its own unit and
//! the rebuild never widens to its ancestors or the document, with or
//! without a transition, in any writing mode.

use super::states::{find, source};
use crate::document::Document;
use std::rc::Rc;

/// Cards whose hover changes an effect of their child (a box change) and
/// not their own style; `TRANSITION` is the child's `transition`, `MODE`
/// the writing mode and direction of the page.
const CARDS: &str = "<!doctype html><style>:root{MODE}\
    .card{padding:2px} .t{display:block;opacity:.5;transition:TRANSITION}\
    .card:hover .t{opacity:1}</style><body>\
    <div class=card id=c><span class=t id=tc>x</span></div>\
    <div class=card id=d><span class=t id=td>y</span></div>\
    <div class=card id=e><span class=t id=te>z</span></div></body>";

/// What one move did: the document was built again, the box executor
/// widened a root past its element, the first box a rebuilt subtree found
/// other than the retained one, the refusals of the plan.
#[derive(Debug, Default, PartialEq)]
struct Move {
    rebuilt: bool,
    widened: Vec<String>,
    isolated: Option<String>,
    refused: Vec<String>,
}

/// Hover `ids` in turn, 100 ms apart on the timeline, on `page`; with each
/// move, the opacity of the hovered card's child, the tags of the roots
/// whose boxes the move rebuilt and whether each rebuilt one box.
type Moved = (Move, Option<f32>, (Vec<String>, bool));

fn hand_over(page: &str, ids: &[&str]) -> Vec<Moved> {
    let mut doc = Document::builder(page, "").build().unwrap();
    let (_one, _reader) = crate::why::test_reader();
    let mut moves = Vec::new();
    for (at, id) in ids.iter().enumerate() {
        let time = std::time::Duration::from_millis(1000 + 100 * at as u64);
        doc.state.animation.set_elapsed(Some(time));
        let target = source(&doc.source_dom(), id).unwrap();
        let values = doc.state.values.clone();
        doc.set_hovered(Some(&target)).unwrap();
        let causes = crate::why::take().journal.causes;
        let code = |c: &&kamin_style::journal::Cause, code: &str| c.code == code;
        let m = Move {
            rebuilt: !Rc::ptr_eq(&values, &doc.state.values),
            widened: causes
                .iter()
                .filter(|c| code(c, "paint_path.rebox_widened"))
                .map(|c| c.detail.clone())
                .collect(),
            isolated: causes
                .iter()
                .find(|c| code(c, "paint_path.rebox_isolated"))
                .map(|c| c.detail.clone()),
            // No frame is recorded here: no scene layer takes a write.
            refused: causes
                .iter()
                .filter(|c| c.code.starts_with("paint_path.refused"))
                .filter(|c| c.code != "paint_path.refused_no_layer")
                .map(|c| format!("{} {}", c.code, c.detail))
                .collect(),
        };
        // A card hovered by itself: its child takes the card's hover too.
        let child = format!("t{}", id.trim_start_matches('t'));
        let e = find(&doc.nodes, &child).expect("the child box");
        let units = causes
            .iter()
            .filter(|c| code(c, "paint_path.rebox_unit"))
            .map(|c| {
                c.detail
                    .split_once(' ')
                    .map_or("", |(tag, _)| tag)
                    .to_string()
            });
        let units = units.collect::<Vec<_>>();
        let ids = causes
            .iter()
            .filter(|c| code(c, "paint_path.rebox_unit"))
            .all(|c| c.detail.ends_with(" ids 1"));
        moves.push((m, e.style.computed().reset_effects.opacity, (units, ids)));
    }
    moves
}

#[test]
fn a_hover_handed_between_neighbours_rebuilds_only_their_children() {
    let modes = ["", "direction:rtl", "writing-mode:vertical-rl"];
    let transitions = ["none", "opacity 1s linear", "opacity 50ms linear"];
    for (mode, transition) in modes.iter().flat_map(|m| transitions.map(|t| (m, t))) {
        let page = CARDS
            .replace("TRANSITION", transition)
            .replace("MODE", mode);
        let moves = hand_over(&page, &["tc", "td", "te", "tc", "d", "td"]);
        // The children that leave and take a card's hover, one box each;
        // a move within one card rebuilds none.
        let rebuilt = [1, 2, 2, 2, 2, 0];
        for (at, (m, opacity, (units, one))) in moves.into_iter().enumerate() {
            let what = format!("{mode} {transition}: move {at}");
            assert_eq!(m, Move::default(), "{what}");
            assert_eq!(
                opacity,
                Some(1.0),
                "{what}: the child takes its card's hover"
            );
            assert!(units.iter().all(|t| t == "<span"), "{what}: {units:?}");
            assert_eq!(units.len(), rebuilt[at], "{what}: {units:?}");
            assert!(one, "{what}: a unit of more than one box");
        }
    }
}
