//! Снимок экрана: что программа вывела, то и видно.

use super::*;
use crate::term::Dims;
use alacritty_terminal::event::VoidListener;
use alacritty_terminal::selection::{Selection, SelectionType};
use alacritty_terminal::term::Config;
use alacritty_terminal::vte::ansi::Processor;

const INK: Ink = Ink {
    fg: 0xe0e0e0ff,
    bg: 0x0d1117ff,
    cursor: 0xff8800ff,
};

fn terminal(output: &str) -> Term<VoidListener> {
    let mut term = Term::new(Config::default(), &Dims { cols: 20, rows: 3 }, VoidListener);
    let mut parser: Processor = Processor::new();
    parser.advance(&mut term, output.as_bytes());
    term
}

fn first_row(output: &str) -> Vec<Span> {
    capture(&terminal(output), &INK).rows.remove(0).spans
}

#[test]
fn colours_and_attributes_reach_the_screen() {
    let row = first_row("\x1b[1;4;31;44mA\x1b[0;3;9mB\x1b[0mC");
    assert_eq!(row[0].style.bg, Some(INK.indexed(4)));
    assert!(row[0].style.bold);
    assert_eq!(row[0].style.underline.unwrap().0, Underline::Single);
    assert!(row[1].style.italic && row[1].style.strike);
    assert_eq!((row[2].text.as_str(), row[2].style.bg), ("C", None));
}

#[test]
fn inverse_swaps_text_and_background() {
    let style = first_row("\x1b[7mmenu")[0].style;
    assert_eq!((style.fg, style.bg), (INK.bg, Some(INK.fg)));
}

#[test]
fn a_coloured_empty_tail_is_kept_and_a_plain_one_is_not() {
    let plain = first_row("a b   ");
    assert_eq!((plain[0].text.as_str(), plain[0].cells), ("a b", 3));
    let row = first_row("\x1b[42m\x1b[K");
    assert_eq!((row[0].col, row[0].cells), (0, 20));
}

#[test]
fn a_wide_character_takes_exactly_two_cells() {
    let row = first_row("a漢b");
    let places: Vec<_> = row.iter().map(|s| (s.col, s.cells, s.alone)).collect();
    assert_eq!(places[..2], [(0, 1, false), (1, 2, true)]);
    assert_eq!((row[2].col, &row[2].text[..1]), (3, "b"));
}

#[test]
fn a_tab_leads_to_the_next_eighth_cell() {
    let row = first_row("ab\tc\t漢");
    assert_eq!(row[0].text, "ab      c       ");
    assert_eq!((row[1].col, row[1].text.as_str()), (16, "漢"));
}

#[test]
fn a_combining_mark_stays_with_its_letter() {
    let row = first_row("e\u{301}x");
    assert_eq!((row[0].text.as_str(), row[0].alone), ("e\u{301}", true));
}

#[test]
fn hidden_text_is_blank() {
    assert!(first_row("\x1b[8msecret").is_empty());
}

#[test]
fn the_cursor_follows_the_program() {
    let cursor = capture(&terminal("ab"), &INK).cursor.unwrap();
    assert_eq!((cursor.col, cursor.row, cursor.cells), (2, 0, 1));
    assert_eq!(capture(&terminal("\x1b[?25l"), &INK).cursor, None);
    let beam = capture(&terminal("\x1b[6 q"), &INK).cursor.unwrap();
    assert_eq!((beam.shape, beam.blinking), (CursorShape::Beam, false));
}

#[test]
fn the_cursor_scrolls_away_with_the_screen() {
    use alacritty_terminal::grid::Scroll;
    let mut term = terminal("1\r\n2\r\n3\r\n4\r\n5");
    term.scroll_display(Scroll::Delta(1));
    let screen = capture(&term, &INK);
    assert_eq!(screen.cursor, None);
    assert_eq!(screen.rows[0].spans[0].text.trim(), "2");
}

#[test]
fn a_selection_covers_the_dragged_cells() {
    let mut term = terminal("hello");
    let at = |col| Point::new(Line(0), Column(col));
    let mut selection = Selection::new(SelectionType::Simple, at(1), Side::Left);
    selection.update(at(3), Side::Right);
    term.selection = Some(selection);
    let screen = capture(&term, &INK);
    assert_eq!(screen.rows[0].selected, Some((1, 4)));
    assert_eq!(screen.rows[1].selected, None);
}

#[test]
fn the_pointer_picks_the_nearer_half_of_a_cell() {
    assert_eq!(cell_at(2.2, 1.9, 20, 3), (2, 1, Side::Left));
    assert_eq!(cell_at(2.7, -4.0, 20, 3), (2, 0, Side::Right));
    assert_eq!(cell_at(99.0, 99.0, 20, 3), (19, 2, Side::Right));
}

#[test]
fn empty_grid_allocates_no_span_buffers() {
    let grid = std::sync::Mutex::new(Term::new(
        Config::default(),
        &Dims {
            cols: 160,
            rows: 50,
        },
        VoidListener,
    ));
    let mut hold = std::time::Duration::ZERO;
    for _ in 0..100 {
        let guard = grid.lock().unwrap();
        let start = std::time::Instant::now();
        let frame = capture(&guard, &INK);
        hold += start.elapsed();
        drop(guard);
        assert!(frame.rows.iter().all(|r| r.spans.is_empty()));
    }
    eprintln!("empty hold={hold:?}");
}
