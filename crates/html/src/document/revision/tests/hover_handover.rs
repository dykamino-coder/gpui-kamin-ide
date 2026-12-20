//! Handing state between neighbours rebuilds only the affected child boxes.
//! Executor walks enter under the ancestor states for their side of the batch:
//! each root stays an independent unit without widening to the document.
//! The contract covers hover, focus-within and active, with and without transitions.

use super::states::{find, source};
use crate::document::Document;
use markup5ever_rcdom::Handle;
use std::rc::Rc;

/// A card's state changes its child's effect while keeping the card's style intact.
const CARDS: &str = "<!doctype html><style>:root{MODE}\
    .card{padding:2px} .t{display:block;opacity:.5;transition:TRANSITION}\
    .card:STATE .t{opacity:1}</style><body>\
    <div class=card id=c><span class=t id=tc>x</span></div>\
    <div class=card id=d><span class=t id=td>y</span></div>\
    <div class=card id=e><span class=t id=te>z</span></div></body>";

/// Document rebuild, widened roots, isolated mismatch and plan refusals.
#[derive(Debug, Default, PartialEq)]
struct Move {
    rebuilt: bool,
    widened: Vec<String>,
    isolated: Option<String>,
    refused: Vec<String>,
}

/// Move result, child opacity, unit roots and the one-box-per-root condition.
type Moved = (Move, Option<f32>, (Vec<String>, bool));
type SetState = fn(&mut Document, &Handle);

fn hand_over(page: &str, ids: &[&str], set: SetState) -> Vec<Moved> {
    let mut doc = Document::builder(page, "").build().unwrap();
    let (_one, _reader) = crate::why::test_reader();
    let mut moves = Vec::new();
    for (at, id) in ids.iter().enumerate() {
        let time = std::time::Duration::from_millis(1000 + 100 * at as u64);
        doc.state.animation.set_elapsed(Some(time));
        let target = source(&doc.source_dom(), id).unwrap();
        let values = doc.state.values.clone();
        set(&mut doc, &target);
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
            // No frame is recorded: no scene layer accepts the recording.
            refused: causes
                .iter()
                .filter(|c| c.code.starts_with("paint_path.refused"))
                .filter(|c| c.code != "paint_path.refused_no_layer")
                .map(|c| format!("{} {}", c.code, c.detail))
                .collect(),
        };
        // Targeting the card itself must also change its child's effect.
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
    assert_handover("hover", |doc, target| {
        doc.set_hovered(Some(target)).unwrap();
    });
}

#[test]
fn focus_handed_between_neighbours_rebuilds_only_their_children() {
    assert_handover("focus-within", |doc, target| {
        doc.set_focused(Some(target), false).unwrap();
    });
}

#[test]
fn active_handed_between_neighbours_rebuilds_only_their_children() {
    assert_handover("active", |doc, target| {
        doc.set_active(Some(target)).unwrap();
    });
}

fn assert_handover(state: &str, set: SetState) {
    let modes = ["", "direction:rtl", "writing-mode:vertical-rl"];
    let transitions = ["none", "opacity 1s linear", "opacity 50ms linear"];
    for (mode, transition) in modes.iter().flat_map(|m| transitions.map(|t| (m, t))) {
        let page = CARDS
            .replace("STATE", state)
            .replace("TRANSITION", transition)
            .replace("MODE", mode);
        let moves = hand_over(&page, &["tc", "td", "te", "tc", "d", "td"], set);
        // Leaving and entering the state change one child each;
        // handing state within the same card rebuilds nothing.
        let rebuilt = [1, 2, 2, 2, 2, 0];
        for (at, (m, opacity, (units, one))) in moves.into_iter().enumerate() {
            let what = format!("{state} {mode} {transition}: move {at}");
            assert_eq!(m, Move::default(), "{what}");
            assert_eq!(
                opacity,
                Some(1.0),
                "{what}: the child takes its card's state"
            );
            assert!(units.iter().all(|t| t == "<span"), "{what}: {units:?}");
            assert_eq!(units.len(), rebuilt[at], "{what}: {units:?}");
            assert!(one, "{what}: a unit of more than one box");
        }
    }
}
