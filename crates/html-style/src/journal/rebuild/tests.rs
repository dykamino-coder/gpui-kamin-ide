//! The ledger: off, bounds, sources, plans, draws, layout calls, summaries.

use super::*;
use crate::journal::{test_reader, window_frame};
use gpui::dirty_sources::trace;

#[test]
fn off_records_nothing_and_computes_no_detail() {
    let _one = test_reader().0;
    rebuild(Work::Build, 1, 1, "box", || {
        unreachable!("detail while off")
    });
    let plan = Pending::start();
    rebuild(Work::Paint, 1, 1, "box", || {
        unreachable!("detail while off")
    });
    plan.commit();
    layout_call(2);
    assert!(take_rebuilds().is_empty());
}

#[test]
fn records_count_exactly_and_keep_a_bounded_list() {
    let (_one, _sub) = test_reader();
    take_rebuilds();
    let hover = source("state:hover");
    let line = line!() + 1;
    rebuild(Work::Paint, 7, 1, "inh.text_ink", || "a".into());
    for _ in 0..KEPT + 5 {
        rebuild(Work::Build, 9, 3, "box", String::new);
    }
    drop(hover);
    rebuild(Work::Style, 0, 4, "invalidation", String::new);
    let r = take_rebuilds();
    assert_eq!(r.entries.len(), KEPT);
    // 1 + KEPT + 5 + 1 records, KEPT of them kept.
    assert_eq!(r.more, 7);
    assert_eq!(r.counts.nodes, [4, 0, 3 * (KEPT as u64 + 5), 1]);
    assert_eq!(r.counts.records, [1, 0, KEPT as u64 + 5, 1]);
    let first = &r.entries[0];
    assert_eq!(
        (first.source, first.reason, first.node),
        ("state:hover", "inh.text_ink", 7)
    );
    assert!(first.site.file().ends_with("tests.rs") && first.site.line() == line);
    assert_eq!(
        r.counts.top(),
        Some(((Work::Build, "state:hover", "box"), 3 * (KEPT as u64 + 5)))
    );
    assert!(take_rebuilds().is_empty());
}

#[test]
fn top_is_the_largest_group_and_cause_passes_over_the_style_probe_only() {
    let (_one, _sub) = test_reader();
    take_rebuilds();
    let _hover = source("state:hover");
    rebuild(Work::Style, 0, 5, "restyle", String::new);
    rebuild(Work::Layout, 15, 1, "text_box", String::new);
    let r = take_rebuilds();
    // `top` keeps its meaning in journals already written: the most nodes.
    let probe = Some(((Work::Style, "state:hover", "restyle"), 5));
    assert_eq!(r.counts.top(), probe, "{r:#?}");
    let named = Some(((Work::Layout, "state:hover", "text_box"), 1));
    assert_eq!(r.counts.cause(), named, "{r:#?}");
    // Blocks a restyle dropped are laid out again: real work, a cause.
    rebuild(Work::Style, 0, 5, "restyle", String::new);
    rebuild(Work::Layout, 0, 3, "restyle", String::new);
    rebuild(Work::Layout, 15, 1, "text_box", String::new);
    let cause = take_rebuilds().counts.cause();
    assert_eq!(cause, Some(((Work::Layout, "state:hover", "restyle"), 3)));
    // Only the probe: it is the cause.
    rebuild(Work::Style, 0, 2, "restyle", String::new);
    let cause = take_rebuilds().counts.cause();
    assert_eq!(cause, Some(((Work::Style, "state:hover", "restyle"), 2)));
}

#[test]
fn a_plan_keeps_its_records_only_when_it_holds() {
    let (_one, _sub) = test_reader();
    take_rebuilds();
    let refused = Pending::start();
    rebuild(Work::Paint, 3, 1, "background", String::new);
    drop(refused);
    assert!(take_rebuilds().is_empty(), "a refused plan leaves nothing");
    let held = Pending::start();
    rebuild(Work::Paint, 5, 1, "background", String::new);
    rebuild(Work::Paint, 2, 1, "background", String::new);
    held.commit();
    let nodes: Vec<u64> = take_rebuilds().entries.iter().map(|e| e.node).collect();
    // Kept in node order, whatever order the plan made them in.
    assert_eq!(nodes, [2, 5]);
}

#[test]
fn every_built_draw_names_its_work_and_draws_do_not_mix() {
    let (_one, _sub) = test_reader();
    take_rebuilds();
    // Draw A: built with no record of its work.
    frame_miss("frame_miss.key");
    let phases = [std::time::Duration::from_micros(7); 6];
    let began = std::time::Instant::now();
    window_frame(true, Some((began, phases)));
    // Draw B: replayed after a paint written in place.
    rebuild(Work::Paint, 4, 1, "background", String::new);
    window_frame(false, None);
    // Draw C: replayed, no work.
    window_frame(false, None);
    let r = take_rebuilds();
    let [a, b, _] = &r.draws[..] else {
        panic!("{r:#?}")
    };
    assert_eq!(a.phases, Some(phases));
    // The phases lie between the attempt's start and the draw's close.
    assert_eq!(a.phases_from, Some(began));
    assert!(a.at.unwrap() >= began);
    assert_eq!(b.draw, a.draw + 1);
    assert!(a.built && !b.built);
    assert_eq!(a.miss, Some("frame_miss.key"));
    let unattributed = (r.entries.iter()).find(|e| e.reason == "unattributed");
    let unattributed = unattributed.expect("a built draw always has a record");
    assert_eq!(
        (unattributed.draw, unattributed.source),
        (a.draw, "frame_miss.key")
    );
    let paint = r.entries.iter().find(|e| e.work == Work::Paint).unwrap();
    assert_eq!(paint.draw, b.draw);
    assert_eq!(b.records, [0, 0, 0, 1]);
    // A recorder sees every draw, replays without work too (it ties each
    // presented frame to its draws); the panel the last draw that did work.
    let (draws, more) = take_frame_summaries();
    assert_eq!((draws.len(), more), (3, 0));
    assert_eq!(last_rebuild().map(|d| d.draw), Some(b.draw));
    assert!(draws.iter().all(|d| d.at.is_some()));
    // While a draw is open, work done now belongs to it.
    assert_eq!(open_draw(), draws[2].draw + 1);
}

#[test]
fn geometry_keeps_one_row_per_node_in_a_draw() {
    use crate::journal::{Row, geometry, request_geometry, take_geometry};
    let (_one, _sub) = test_reader();
    let _asked = request_geometry();
    take_geometry();
    for phase in ["prepaint", "replay"] {
        geometry(|| Row {
            node: 3,
            kind: "sticky",
            phase,
            ..Default::default()
        });
    }
    window_frame(false, None);
    geometry(|| Row {
        node: 3,
        kind: "sticky",
        phase: "replay",
        ..Default::default()
    });
    let (rows, more) = take_geometry();
    let phases: Vec<&str> = rows.iter().map(|r| r.phase).collect();
    assert_eq!((phases, more), (vec!["replay", "replay"], 0));
    assert_eq!(rows[1].draw, rows[0].draw + 1);
}

#[test]
fn a_repeated_layout_names_what_gpui_saw_change() {
    let (_one, _sub) = test_reader();
    let _trace = trace::Trace::start();
    take_rebuilds();
    draw_request(|| "a pointer move changed :hover".into());
    layout_call(1);
    trace::push_with("layout_retry", std::panic::Location::caller(), || {
        "layout input 7 changed".into()
    });
    layout_call(2);
    layout_call(3);
    window_frame(true, None);
    let calls = take_rebuilds().layout_calls;
    assert_eq!(calls.len(), 3, "{calls:#?}");
    assert!(
        calls[0]
            .initiator
            .starts_with("draw after a pointer move changed :hover at "),
        "{calls:#?}"
    );
    assert!(
        calls[1].initiator.starts_with("layout_retry at "),
        "{calls:#?}"
    );
    assert!(calls[1].initiator.ends_with("layout input 7 changed"));
    assert!(calls[2].initiator.starts_with("repeat in the same draw"));
    assert!(calls.iter().all(|c| c.draw == calls[0].draw));
    // The request belonged to that draw: the next draw is a plain one.
    layout_call(1);
    assert_eq!(take_rebuilds().layout_calls[0].initiator, "draw");
}
