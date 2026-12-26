//! KaminIDE patch: tests of request identities (`crate::solved::identity`).

use super::*;

#[test]
fn names_follow_scopes_not_the_order_of_siblings() {
    let names = |skip_first: bool| {
        let frame = begin_frame();
        let mut made = Vec::new();
        if !skip_first {
            made.push(("a", with_layout_identity(1, element)));
        }
        made.push(("b", with_layout_identity(2, element)));
        made.push(("b again", with_layout_identity(2, element)));
        let out: Vec<_> = made.into_iter().map(|(what, origin)| (what, named(origin), request())).collect();
        drop(frame);
        out
    };
    let full = names(false);
    let culled = names(true);
    assert_eq!(full[1].1, culled[0].1, "a missing sibling shifts no element");
    assert_ne!(full[1].1, full[2].1, "a key entered twice gets two names");
    assert_eq!(element(), 0, "outside a frame nothing is named");
}

#[test]
fn an_element_is_named_where_it_is_requested_not_where_it_was_made() {
    let name = |in_measure: bool| {
        let frame = begin_frame();
        let origin = if in_measure {
            let _m = enter_measure();
            with_layout_identity(7, element)
        } else {
            with_layout_identity(7, element)
        };
        let name = named(origin);
        drop(frame);
        name
    };
    assert_eq!(name(false), name(true));
}

#[test]
fn a_measure_scope_does_not_shift_the_names_around_it() {
    let named = |measure: bool| {
        let frame = begin_frame();
        let first = element();
        if measure {
            let _m = enter_measure();
            element();
            request();
        }
        let second = (element(), request());
        drop(frame);
        (first, second)
    };
    assert_eq!(named(false), named(true));
}

#[test]
fn a_frame_that_panics_stops_naming() {
    let failed = std::panic::catch_unwind(|| {
        let _names = begin_frame();
        let _measure = enter_measure();
        let _host = enter_layout_identity(5);
        named(element());
        panic!("a frame that fails while it names");
    });
    assert!(failed.is_err());
    assert!(!on(), "naming outlived the failed frame");
    assert_eq!(entered_len(), 0, "the failed frame's names are kept");
    assert!(!solved_layout_measure(), "a later frame would think it measures");
}

#[test]
fn what_runs_inside_a_measure_knows_it_and_nothing_outside_does() {
    let frame = begin_frame();
    assert!(!solved_layout_measure(), "a frame outside measures");
    {
        let _m = enter_measure();
        assert!(solved_layout_measure(), "the measure itself");
        let _host = enter_layout_identity(3);
        let _phase = enter_phase(element(), Phase::Request);
        assert!(solved_layout_measure(), "a host and an element phase inside the measure");
    }
    let host = enter_layout_identity(3);
    assert!(!solved_layout_measure(), "a host after the measure left");
    drop(host);
    drop(frame);
    let _m = enter_measure();
    assert!(!solved_layout_measure(), "no solved-layout mode, no measure of it");
}
