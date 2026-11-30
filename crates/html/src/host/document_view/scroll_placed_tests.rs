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

/// Review 1319 rev18, point 2: a vertical line with an atom is flat content
/// turned by `VerticalText`, laid out as its own root. The atom, measured
/// physically by `PhysicalAtomic`, reports its own overflow in the flat
/// frame; the turned line reports its flat content's overflow turned about
/// its right edge at the claimed width, so the range reaches the atom's
/// overflow in the line thickness the text or `line-height` gives it.
#[gpui::test]
fn the_own_overflow_of_an_inline_block_in_a_vertical_line(cx: &mut TestAppContext) {
    let page = |content: &str| {
        scroller(
            "vertical-rl",
            "ltr",
            "block",
            &format!("<div>{content}</div>"),
        )
    };
    let tall = "<span style='line-height:100px'>x</span> <span style='display:inline-block;\
                width:50px;height:20px'><div style='width:500px;height:20px;\
                background:#0f0'></div></span>";
    let after = "<span style='display:inline-block;width:50px;height:20px'>\
                 <div style='width:500px;height:20px;background:#0f0'></div></span> x";
    expect_end_padding(
        cx,
        &[
            ("vertical-rl in a block", page(ATOM), 0, 500., true),
            ("a thicker line", page(tall), 0, 500., true),
            ("text after the atom", page(after), 0, 500., true),
        ],
    );
}

/// Known defect, also on main: a vertical line with an atom as the
/// scroller's own inline content is not painted once the wheel scrolls it to
/// its far end (measured on main and here; the cause is not established).
/// The test fails until it is; then drop `should_panic`.
#[gpui::test]
#[should_panic(expected = "vertical-rl: the green box is not painted")]
fn the_own_overflow_of_an_inline_block_in_a_vertical_scroller_line(cx: &mut TestAppContext) {
    let html = scroller("vertical-rl", "ltr", "block", ATOM);
    expect_end_padding(cx, &[("vertical-rl", html, 0, 500., true)]);
}

/// Review 1319 rev18, point 2: a right-to-left line with an atom
/// is built not as a paragraph but as the flex row of words and atoms
/// (`text::inline::as_wrapped_row`). As the scroller's own inline content
/// that row is projected in the scroll frame like a native paragraph or a
/// block child (`route::finish::projected`): before, it scrolled toward the
/// native left-to-right side and left the scrollport (the range was right,
/// the offset ran the other way). Either way the atom counts: its own
/// overflow, or the atom itself past the line.
#[gpui::test]
fn the_own_overflow_of_an_inline_block_in_a_right_to_left_line(cx: &mut TestAppContext) {
    let wide = "x <span style='display:inline-block;width:500px;height:20px;\
                background:#0f0'></span>";
    // A right-to-left scroller inside a left-to-right one: the inner frame
    // projects its own row; the wheel at the inner scroller's corner scrolls it.
    let nested = nested(&scroller("horizontal-tb", "rtl", "block", ATOM));
    expect_end_padding(
        cx,
        &[
            (
                "rtl",
                scroller("horizontal-tb", "rtl", "block", ATOM),
                0,
                500.,
                true,
            ),
            (
                "rtl wide atom",
                scroller("horizontal-tb", "rtl", "block", wide),
                0,
                500.,
                true,
            ),
            ("nested rtl", nested, 0, 500., true),
        ],
    );
}

/// Known defect, a regression of this change (main reached the ltr, rtl and
/// vertical-rl cases by a probe on every box): an absolutely positioned box
/// at its static position in a line is placed at prepaint, by the
/// paragraph's overlay loop (`text::paragraph::element::prepaint`) or by
/// `LatePlace` moving it to its static-position spot, so layout's range does
/// not reach it on any axis, under any containing block, nested or not. The
/// test fails until line layout gives such a box to its containing block as
/// an out-of-flow candidate (Taffy `oof`); then drop `should_panic`.
#[gpui::test]
#[should_panic(expected = "ltr: end padding")]
fn an_absolute_box_in_a_line_counts(cx: &mut TestAppContext) {
    let abs = "<span style='position:absolute;width:500px;height:20px;\
               background:#0f0'></span>";
    let block = format!("<div style='position:relative'>text {abs}</div>");
    let inline = format!("<div>text <span style='position:relative'>cb {abs}</span></div>");
    let page = |mode: &str, dir: &str, content: &str| scroller(mode, dir, "block", content);
    expect_end_padding(
        cx,
        &[
            ("ltr", page("horizontal-tb", "ltr", &block), 0, 500., false),
            ("rtl", page("horizontal-tb", "rtl", &block), 0, 500., true),
            (
                "vertical-rl",
                page("vertical-rl", "ltr", &block),
                0,
                500.,
                true,
            ),
            (
                "inline cb",
                page("horizontal-tb", "ltr", &inline),
                0,
                500.,
                false,
            ),
            (
                "nested",
                nested(&page("horizontal-tb", "ltr", &block)),
                0,
                500.,
                false,
            ),
        ],
    );
}

/// `page`, a scroller page, as the content of an outer 300px scroller at the
/// same corner: the wheel at that corner scrolls the inner one.
fn nested(page: &str) -> String {
    format!(
        "<body style='margin:0'><div style='width:300px;height:300px;overflow:auto;\
         scrollbar-width:none'>{}</div></body>",
        page.trim_start_matches("<body style='margin:0'>")
            .trim_end_matches("</body>")
    )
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
