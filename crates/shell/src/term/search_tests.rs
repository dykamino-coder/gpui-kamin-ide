//! Поиск по выводу и истории.

use super::*;
use crate::term::Dims;
use alacritty_terminal::event::VoidListener;
use alacritty_terminal::term::Config;
use alacritty_terminal::vte::ansi::Processor;

fn terminal(output: &str) -> Term<VoidListener> {
    let mut term = Term::new(Config::default(), &Dims { cols: 10, rows: 3 }, VoidListener);
    let mut parser: Processor = Processor::new();
    parser.advance(&mut term, output.as_bytes());
    term
}

fn find(query: &str, case: bool) -> Find {
    let mut find = Find::default();
    find.set(query, case);
    find
}

#[test]
fn steps_up_from_the_newest_match_and_round_again() {
    let mut term = terminal("err 1\r\nok\r\nerr 2\r\nok\r\nok\r\nerr 3");
    let mut find = find("err", false);
    let mut places = Vec::new();
    for _ in 0..4 {
        find.step(&mut term, true);
        places.push((find.place, term.grid().display_offset()));
    }
    // История: первые три строки; экран едет за совпадением.
    assert_eq!(places, [(3, 0), (2, 2), (1, 3), (3, 0)]);
    assert_eq!(find.total, 3);
    find.step(&mut term, false);
    assert_eq!(find.place, 1);
    assert_eq!(term.selection_to_string().as_deref(), Some("err"));
}

#[test]
fn takes_the_query_literally_and_minds_the_case_when_asked() {
    let term = terminal("a.b axb\r\nA.B");
    let total = |query, case| {
        let mut find = find(query, case);
        find.recount(&term);
        find.total
    };
    assert_eq!((total("a.b", false), total("a.b", true)), (2, 1));
    assert_eq!((total("A.B", false), total("A.B", true)), (2, 1));
    assert_eq!((total("", false), total("(", false)), (0, 0));
}

#[test]
fn finds_text_across_a_wrapped_line() {
    let mut term = terminal("12345678needle");
    let mut find = find("needle", false);
    assert_eq!(find.visible(&term), [(0, 8, 10), (1, 0, 4)]);
    find.step(&mut term, true);
    assert_eq!((find.place, find.total), (1, 1));
}

#[test]
fn shows_only_what_is_on_the_screen() {
    let term = terminal("x\r\nx\r\nx\r\nx\r\nx");
    let mut find = find("x", false);
    assert_eq!(find.visible(&term), [(0, 0, 1), (1, 0, 1), (2, 0, 1)]);
    find.recount(&term);
    assert_eq!((find.place, find.total), (0, 5));
}

#[test]
fn nothing_found_leaves_the_screen_alone() {
    let mut term = terminal("1\r\n2\r\n3\r\n4");
    let mut find = find("no such", false);
    find.step(&mut term, true);
    assert_eq!((find.total, term.grid().display_offset()), (0, 0));
    assert!(term.selection.is_none());
}
