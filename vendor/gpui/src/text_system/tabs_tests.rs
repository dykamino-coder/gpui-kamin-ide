use super::*;
use crate::{NoopTextSystem, TextSystem, black, font};

const EM: f32 = 6.;

fn system() -> WindowTextSystem {
    WindowTextSystem::new(Arc::new(TextSystem::new(Arc::new(NoopTextSystem))))
}

fn run(len: usize) -> TextRun {
    TextRun {
        len,
        font: font("Any"),
        color: black(),
        background_color: None,
        font_size: None,
        background_pad: Default::default(),
        background_radius: Default::default(),
        background_line_gap: false,
        background_owner: 0,
        background_border: None,
        underline: None,
        strikethrough: None,
    }
}

/// Every character is 6 px wide, an emoji 12 px.
fn line(text: &str, tabs: TabStops) -> ShapedLine {
    system().shape_line_tabbed(text.to_string().into(), px(10.), &[run(text.len())], tabs)
}

fn columns(text: &str) -> Vec<f32> {
    let line = line(text, TabStops::new(px(EM), 4));
    text.char_indices()
        .map(|(ix, _)| ix)
        .chain([text.len()])
        .map(|ix| (line.x_for_index(ix).as_f32() / EM * 100.).round() / 100.)
        .collect()
}

#[test]
fn a_tab_reaches_the_next_stop_from_the_start_of_the_line() {
    assert_eq!(columns("\tx"), [0., 4., 5.]);
    assert_eq!(columns("a\tx"), [0., 1., 4., 5.]);
    assert_eq!(columns("abc\tx"), [0., 1., 2., 3., 4., 5.]);
    assert_eq!(columns("abcd\tx"), [0., 1., 2., 3., 4., 8., 9.]);
    assert_eq!(columns("  \tx"), [0., 1., 2., 4., 5.]);
    assert_eq!(columns("\t\tx"), [0., 4., 8., 9.]);
    assert_eq!(columns("a\tb\t"), [0., 1., 4., 5., 8.]);
    assert_eq!(
        columns("\u{43f}\u{440}\u{438}\tx"),
        [0., 1., 2., 3., 4., 5.]
    );
    assert_eq!(columns("🌳\tx"), [0., 2., 4., 5.]);
    assert_eq!(columns("plain"), [0., 1., 2., 3., 4., 5.]);
}

#[test]
fn a_row_below_the_first_keeps_the_stops_of_its_line() {
    let tabs = TabStops::new(px(EM), 4);
    // Six columns are above: the stops of the row are at 2, 6, ...
    let row = line("a\tb\tc", tabs.after(px(6. * EM)));
    assert_eq!(row.x_for_index(2), px(2. * EM));
    assert_eq!(row.x_for_index(4), px(6. * EM));
}

#[test]
fn a_stop_nearer_than_half_a_space_is_passed_over() {
    let tabs = TabStops::new(px(EM), 4);
    assert_eq!(tabs.next(px(4. * EM - 0.01)), px(8. * EM));
    assert_eq!(tabs.next(px(4. * EM + 0.01)), px(8. * EM));
    assert_eq!(tabs.next(px(3. * EM)), px(4. * EM));
}

#[test]
fn a_click_on_a_tab_goes_to_its_nearer_side() {
    let line = line("\tx", TabStops::new(px(EM), 4));
    assert_eq!(line.closest_index_for_x(px(1.9 * EM)), 0);
    assert_eq!(line.closest_index_for_x(px(2.1 * EM)), 1);
    assert_eq!(line.index_for_x(px(3.9 * EM)), Some(0));
    assert_eq!(line.index_for_x(px(4.1 * EM)), Some(1));
}

#[test]
fn cached_lines_differ_by_their_stops_and_a_line_without_tabs_does_not() {
    let system = system();
    let layout = |text: &str, columns, start| {
        let tabs = TabStops::new(px(EM), columns).after(px(start));
        system.layout_line_tabbed(text, px(10.), &[run(text.len())], tabs)
    };
    assert_eq!(layout("\tx", 4, 0.).width, px(5. * EM));
    assert_eq!(layout("\tx", 8, 0.).width, px(9. * EM));
    assert!(Arc::ptr_eq(
        &layout("\tx", 4, 0.),
        &layout("\tx", 4, 8. * EM)
    ));
    let plain = system.layout_line("x", px(10.), &[run(1)], None);
    assert!(Arc::ptr_eq(&layout("x", 4, 0.), &plain));
}
