//! Geometry that is not a child box of the scroller's layout tree still
//! counts in its range (CSS Overflow 3 §2.2): an inline-block's own
//! overflow, an absolutely positioned box placed in a line, and the
//! fragments of a multicol container wherever its columns run (css-multicol-1
//! §8.2: overflow columns, and a monolithic piece taller than its column).

use super::scroll_axes_tests::{BOX, PAD, green, scroller, wheel_to_far_end};
use super::tests::{frame, open};
use gpui::TestAppContext;

/// The green box of `length` along `axis` on the page `html`, scrolled to
/// the far end: how far its far side lies from the scroller's far edge on
/// `axis` when that axis runs from its end (`reversed`) or not.
fn end_padding(
    cx: &mut TestAppContext,
    html: &str,
    axis: usize,
    length: f32,
    reversed: bool,
) -> Result<f32, String> {
    let mut app = cx.clone();
    let (_, vcx) = open(&mut app, html);
    frame(vcx);
    wheel_to_far_end(vcx);
    let at = green(vcx, axis, length).ok_or("the green box is not painted")?;
    let (start, end) = at[axis];
    Ok(if reversed { start } else { BOX - end })
}

fn expect_end_padding(cx: &mut TestAppContext, cases: &[(&str, String, usize, f32, bool)]) {
    let failures: Vec<String> = cases
        .iter()
        .filter_map(|(case, html, axis, length, reversed)| {
            match end_padding(cx, html, *axis, *length, *reversed) {
                Ok(end) if (end - PAD).abs() <= 0.5 => None,
                Ok(end) => Some(format!("{case}: end padding {end}, expected {PAD}")),
                Err(e) => Some(format!("{case}: {e}")),
            }
        })
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Review 1319 rev18, point 2: an inline-block is laid out as its own root,
/// and its line carries only its width; its own overflow (a 500px child of
/// a 50px inline-block) still reaches the scroller's end padding
/// (`Paragraph::atoms_overflow`).
#[gpui::test]
fn the_own_overflow_of_an_inline_block_counts(cx: &mut TestAppContext) {
    let html = scroller("horizontal-tb", "ltr", "block", ATOM);
    expect_end_padding(cx, &[("ltr", html, 0, 500., false)]);
}

const ATOM: &str = "x <span style='display:inline-block;width:50px;height:20px'>\
                    <div style='width:500px;height:20px;background:#0f0'></div></span>";

/// Known defect, recorded by review 1319 rev18: a right-to-left line with
/// an atom is not a paragraph but the flex row of words and atoms
/// (`text::inline::as_wrapped_row`), and the atom's own overflow toward the
/// left does not reach the scroller's range there; plain Taffy flex rows,
/// reversed or not, in a right-to-left scroller do reach it. The test fails
/// until that route reports it; then drop `should_panic`.
#[gpui::test]
#[should_panic(expected = "rtl:")]
fn the_own_overflow_of_an_inline_block_in_a_right_to_left_line(cx: &mut TestAppContext) {
    let html = scroller("horizontal-tb", "rtl", "block", ATOM);
    expect_end_padding(cx, &[("rtl", html, 0, 500., true)]);
}

/// Known defect, recorded by review 1319 rev18: an absolutely positioned
/// box at its static position in a line is laid out and placed by the
/// paragraph's prepaint (`text::paragraph::element::prepaint`), not by
/// layout, so the range layout gives does not reach it. The test fails until
/// such a box is placed by layout; then drop `should_panic`.
#[gpui::test]
#[should_panic(expected = "ltr: end padding")]
fn an_absolute_box_in_a_line_counts(cx: &mut TestAppContext) {
    let content = "<div style='position:relative'>text \
                   <span style='position:absolute;width:500px;height:20px;\
                   background:#0f0'></span></div>";
    let html = scroller("horizontal-tb", "ltr", "block", content);
    expect_end_padding(cx, &[("ltr", html, 0, 500., false)]);
}

/// Eight 100px columns of a 200px multicol container `100px` tall; the last
/// holds the green block.
fn columns() -> String {
    let blocks = "<div style='block-size:100px;background:#00f'></div>".repeat(7);
    format!(
        "<div style='inline-size:200px;block-size:100px;column-width:100px;column-gap:0;\
         column-fill:auto'>{blocks}<div style='block-size:100px;inline-size:100px;\
         background:#0f0'></div></div>"
    )
}

/// Review 1319 rev18, point 3: the fragments of a multicol container count
/// where paint places them (`ColumnStack::reach`): in a vertical-lr stack the
/// overflow columns run down.
#[gpui::test]
fn overflow_columns_of_a_vertical_stack_scroll_to_their_end(cx: &mut TestAppContext) {
    let html = scroller("vertical-lr", "ltr", "block", &columns());
    expect_end_padding(cx, &[("vertical-lr ltr", html, 1, 100., false)]);
}

/// Known defect, recorded by review 1319 rev18: the column stack places its
/// columns from the left or top whatever the inline direction (measured on
/// the painted quads: a right-to-left stack paints them rightward, a
/// sideways-lr one downward), where css-multicol-1 §2 runs them along the
/// inline axis. The range follows the placement paint makes, so the last
/// column is not reached on its own side. The test fails until the stack
/// places columns along its inline direction; then drop `should_panic`.
#[gpui::test]
#[should_panic(expected = "the green box is not painted")]
fn overflow_columns_run_along_a_reversed_inline_axis(cx: &mut TestAppContext) {
    let cases = [
        (
            "horizontal-tb rtl",
            scroller("horizontal-tb", "rtl", "block", &columns()),
            0,
            100.,
            true,
        ),
        (
            "sideways-lr ltr",
            scroller("sideways-lr", "ltr", "block", &columns()),
            1,
            100.,
            true,
        ),
    ];
    expect_end_padding(cx, &cases);
}

/// Review 1319 rev18, point 3: a monolithic piece taller than its column (a
/// 300px inline-block in 100px columns) overflows the multicol container
/// along the block axis, and the scroller reaches its end.
#[gpui::test]
fn a_monolithic_piece_taller_than_its_column_counts(cx: &mut TestAppContext) {
    let content = "<div style='width:200px;height:100px;column-count:2;column-gap:0;\
                   column-fill:auto;line-height:0'><div style='display:inline-block;\
                   width:100px;height:300px;background:#0f0'></div></div>";
    let html = scroller("horizontal-tb", "ltr", "block", content);
    expect_end_padding(cx, &[("horizontal-tb ltr", html, 1, 300., false)]);
}
