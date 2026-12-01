//! The ledger: off, bounds, sources, layout calls and the frame summary.

use super::*;
use crate::journal::test_reader;

#[test]
fn off_records_nothing_and_computes_no_detail() {
    let _one = test_reader().0;
    rebuild(Work::Build, 1, 1, "box", || {
        unreachable!("detail while off")
    });
    layout_input(|| unreachable!("detail while off"));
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
    assert_eq!(r.nodes, [4, 0, 3 * (KEPT as u64 + 5), 1]);
    assert_eq!(r.records, [1, 0, KEPT as u64 + 5, 1]);
    let first = &r.entries[0];
    assert_eq!(
        (first.source, first.reason, first.node),
        ("state:hover", "inh.text_ink", 7)
    );
    assert!(first.site.file().ends_with("tests.rs") && first.site.line() == line);
    assert_eq!(
        r.top(),
        Some(((Work::Build, "state:hover", "box"), 3 * (KEPT as u64 + 5)))
    );
    assert!(take_rebuilds().is_empty());
}

#[test]
fn a_repeated_layout_names_the_input_that_changed() {
    let (_one, _sub) = test_reader();
    take_rebuilds();
    layout_call(1);
    layout_input(|| "container size 7".into());
    layout_call(2);
    layout_call(3);
    let calls = take_rebuilds().layout_calls;
    assert_eq!(calls.len(), 3);
    assert_eq!(calls[0].initiator, "draw");
    assert!(
        calls[1]
            .initiator
            .starts_with("layout_input container size 7 at ")
    );
    assert!(calls[1].initiator.contains("rebuild/tests.rs:"));
    assert!(calls[2].initiator.starts_with("repeat in the same draw"));
    // The input that asked for a draw names its first call.
    draw_request(|| "a pointer move changed :hover".into());
    layout_call(1);
    let first = &take_rebuilds().layout_calls[0];
    assert!(
        first
            .initiator
            .starts_with("draw after a pointer move changed :hover at "),
        "{first:?}"
    );
}

#[test]
fn the_panel_summary_is_the_last_frame_that_did_work() {
    let (_one, _sub) = test_reader();
    take_rebuilds();
    rebuild(Work::Paint, 3, 2, "background", String::new);
    layout_call(1);
    crate::journal::window_frame();
    let worked = last_rebuild().unwrap();
    assert_eq!(worked.nodes, [0, 0, 0, 2]);
    assert_eq!(worked.top.unwrap().0, (Work::Paint, "frame", "background"));
    // A replayed frame keeps the summary of the frame that worked.
    layout_call(1);
    crate::journal::window_frame();
    assert_eq!(last_rebuild(), Some(worked.clone()));
    // A recorder takes each frame that did work, with its time.
    let (frames, more) = take_frame_summaries();
    assert_eq!((frames.last(), more), (Some(&worked), 0));
    assert!(worked.at.is_some());
    take_rebuilds();
}
