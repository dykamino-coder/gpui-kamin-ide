//! One scroll range rule for every writing mode, direction and producer of
//! scrollable overflow (CSS Overflow 3 §2.2, CSS Writing Modes 4 §6, CSSOM
//! View: the scroll origin sits at the start edge of each axis): content
//! laid out from the start corner of a scroller with padding starts the
//! start padding inside the start edge, and scrolled to the far end it ends
//! the end padding inside the end edge, whichever physical side either one
//! is on and whichever box (block, grid, flex, float, line) placed it.

use super::tests::{frame, open};
use gpui::{ScrollDelta, ScrollWheelEvent, TestAppContext, VisualTestContext, point, px};

/// (writing-mode, direction, physical axes running from their end).
const MODES: [(&str, &str, [bool; 2]); 8] = [
    ("horizontal-tb", "ltr", [false, false]),
    ("horizontal-tb", "rtl", [true, false]),
    ("vertical-rl", "ltr", [true, false]),
    ("vertical-lr", "ltr", [false, false]),
    ("vertical-rl", "rtl", [true, true]),
    ("vertical-lr", "rtl", [false, true]),
    ("sideways-rl", "ltr", [true, false]),
    ("sideways-lr", "ltr", [false, true]),
];

/// The scroller's border box (200px content, 20px padding, no bars).
pub(super) const BOX: f32 = 240.;
pub(super) const PAD: f32 = 20.;
/// The content's length along an axis it overflows.
const LONG: f32 = 500.;

/// The painted opaque green box of `length` along `axis`, as (start,
/// end) on each physical axis in CSS px.
pub(super) fn green(
    cx: &mut VisualTestContext,
    axis: usize,
    length: f32,
) -> Option<[(f32, f32); 2]> {
    cx.update(|window, _| {
        let s = window.scale_factor();
        window.painted_quads().into_iter().find_map(|q| {
            let fill = format!("{:?}", q.background);
            let opaque_green = fill.contains("h: 0.33333334") && fill.contains("a: 1.0");
            let t = q.transformation.translation;
            let x = (q.bounds.origin.x.0 + t[0]) / s;
            let y = (q.bounds.origin.y.0 + t[1]) / s;
            let (w, h) = (q.bounds.size.width.0 / s, q.bounds.size.height.0 / s);
            let along = [w, h][axis];
            (opaque_green && (along - length).abs() < 0.5).then_some([(x, x + w), (y, y + h)])
        })
    })
}

pub(super) fn wheel_to_far_end(cx: &mut VisualTestContext) {
    // A negative delta scrolls toward the far end of an axis, whichever
    // physical side that is (a reversed axis projects the offset, as the
    // scroll origin sits at its end); one axis per wheel, a wheel moves along
    // its dominant axis.
    let far = px(-100_000.);
    for (dx, dy) in [(far, px(0.)), (px(0.), far)].repeat(2) {
        cx.simulate_event(ScrollWheelEvent {
            position: point(px(10.), px(10.)),
            delta: ScrollDelta::Pixels(point(dx, dy)),
            ..Default::default()
        });
        frame(cx);
    }
}

/// Where the content's start and far edges must lie on `axis`: at the start
/// padding first, at the end padding once scrolled to the far end.
fn check(
    cx: &mut VisualTestContext,
    case: &str,
    axes: &[usize],
    reversed: [bool; 2],
    failures: &mut Vec<String>,
) {
    let Some(at_start) = green(cx, axes[0], LONG) else {
        failures.push(format!("{case}: the green box is not painted"));
        return;
    };
    wheel_to_far_end(cx);
    let at_end = green(cx, axes[0], LONG).unwrap_or([(f32::NAN, f32::NAN); 2]);
    for &axis in axes {
        let name = ["x", "y"][axis];
        let (start, end) = match reversed[axis] {
            false => (at_start[axis].0, BOX - at_end[axis].1),
            true => (BOX - at_start[axis].1, at_end[axis].0),
        };
        if (start - PAD).abs() > 0.5 || (end - PAD).abs() > 0.5 {
            failures.push(format!(
                "{case} {name}: start padding {start}, end padding at the far end {end} \
                 (first {:?}, scrolled {:?})",
                at_start[axis], at_end[axis]
            ));
        }
    }
}

pub(super) fn scroller(mode: &str, dir: &str, display: &str, content: &str) -> String {
    format!(
        "<body style='margin:0'><div style='width:200px;height:200px;padding:{PAD}px;\
         overflow:auto;scrollbar-width:none;writing-mode:{mode};direction:{dir};\
         display:{display}'>{content}</div></body>"
    )
}

fn each_mode(
    cx: &mut TestAppContext,
    what: &str,
    page: impl Fn(&str, &str) -> Option<(String, Vec<usize>)>,
) {
    let mut failures = Vec::new();
    for (mode, dir, reversed) in MODES {
        let Some((html, axes)) = page(mode, dir) else {
            continue;
        };
        let mut app = cx.clone();
        let (_, vcx) = open(&mut app, &html);
        frame(vcx);
        check(
            vcx,
            &format!("{what} {mode} {dir}"),
            &axes,
            reversed,
            &mut failures,
        );
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

const SQUARE: &str = "<div style='width:500px;height:500px;flex:none;background:#0f0'></div>";

#[gpui::test]
fn a_block_child_scrolls_from_padding_to_padding_in_every_mode(cx: &mut TestAppContext) {
    each_mode(cx, "block", |mode, dir| {
        Some((scroller(mode, dir, "block", SQUARE), vec![0, 1]))
    });
}

#[gpui::test]
fn a_grid_item_scrolls_from_padding_to_padding_in_every_mode(cx: &mut TestAppContext) {
    each_mode(cx, "grid", |mode, dir| {
        Some((scroller(mode, dir, "grid", SQUARE), vec![0, 1]))
    });
}

#[gpui::test]
fn a_flex_item_scrolls_from_padding_to_padding_in_every_mode(cx: &mut TestAppContext) {
    // sideways-lr has its own test below, which records a known defect.
    each_mode(cx, "flex", |mode, dir| {
        (mode != "sideways-lr").then(|| (scroller(mode, dir, "flex", SQUARE), vec![0, 1]))
    });
}

/// Known defect (flex placement, not the scroll range): a sideways-lr flex
/// container places an item that overflows its upward main axis from the
/// top instead of from its main-start (bottom) edge, so the part past the
/// top cannot be scrolled to. The test fails until flex placement is fixed;
/// then drop `should_panic` and the exclusion above.
#[gpui::test]
#[should_panic(expected = "flex sideways-lr ltr y")]
fn a_flex_item_scrolls_from_padding_to_padding_in_sideways_lr(cx: &mut TestAppContext) {
    each_mode(cx, "flex", |mode, dir| {
        (mode == "sideways-lr").then(|| (scroller(mode, dir, "flex", SQUARE), vec![0, 1]))
    });
}

/// Review 1319 rev9: grid lanes measure their items from the scroll origin
/// and add the end padding, as every other producer does.
#[gpui::test]
fn a_grid_lanes_item_scrolls_from_padding_to_padding_in_every_mode(cx: &mut TestAppContext) {
    each_mode(cx, "grid-lanes", |mode, dir| {
        let display = "grid-lanes;grid-template-columns:500px";
        Some((scroller(mode, dir, display, SQUARE), vec![0, 1]))
    });
}

/// Review 1319, finding 9: a float at the inline start of a right-to-left
/// scroller reaches past the left edge, the side it scrolls to.
#[gpui::test]
fn a_float_scrolls_from_padding_to_padding_in_either_direction(cx: &mut TestAppContext) {
    each_mode(cx, "float", |mode, dir| {
        let side = if dir == "rtl" { "right" } else { "left" };
        let float = format!(
            "<div style='float:{side};width:500px;height:500px;background:#0f0'></div>text"
        );
        // The text goes under the float: only the inline axis ends at the float.
        (mode == "horizontal-tb").then(|| (scroller(mode, dir, "block", &float), vec![0]))
    });
}

/// Review 1319, finding 2: a line longer than its scroller, along the inline
/// axis whichever physical axis and direction that is (sideways-lr runs
/// from the bottom up).
#[gpui::test]
fn a_long_line_scrolls_from_padding_to_padding_in_every_mode(cx: &mut TestAppContext) {
    each_mode(cx, "line", |mode, dir| {
        let vertical = mode != "horizontal-tb";
        let (w, h) = if vertical { (20, 500) } else { (500, 20) };
        let atom = format!(
            "<span style='display:inline-block;width:{w}px;height:{h}px;background:#0f0'></span>"
        );
        Some((
            scroller(mode, dir, "block", &atom),
            vec![usize::from(vertical)],
        ))
    });
}

/// The height of the painted blue box (the scroller's background).
fn box_height(cx: &mut VisualTestContext) -> Option<f32> {
    cx.update(|window, _| {
        let s = window.scale_factor();
        window.painted_quads().into_iter().find_map(|q| {
            let fill = format!("{:?}", q.background);
            (fill.contains("h: 0.6666667") && fill.contains("a: 1.0"))
                .then_some(q.bounds.size.height.0 / s)
        })
    })
}

/// Review 1319, finding 5: a scroller sized by its content holds a line
/// aligned to its end or centre as it holds one aligned to its start: the
/// alignment places the line in the box the measure returns, so it adds no
/// overflow and the scroller does not scroll.
#[gpui::test]
fn alignment_adds_no_overflow_to_a_scroller_sized_by_its_content(cx: &mut TestAppContext) {
    let mut failures = Vec::new();
    for sizing in ["display:inline-block", "float:left"] {
        let mut start_aligned = None;
        for align in ["left", "center", "right"] {
            let html = format!(
                "<body style='margin:0'><div style='{sizing};overflow:auto;text-align:{align};\
                 background:#00f'>\
                 <span style='display:inline-block;width:300px;height:20px;\
                 background:#0f0'></span></div></body>"
            );
            let mut app = cx.clone();
            let (_, vcx) = open(&mut app, &html);
            frame(vcx);
            // A bar layout decided from a false overflow makes the box taller.
            let height = box_height(vcx);
            if *start_aligned.get_or_insert(height) != height {
                failures.push(format!(
                    "{sizing} {align}: height {height:?} against {start_aligned:?}"
                ));
            }
            let first = green(vcx, 0, 300.);
            wheel_to_far_end(vcx);
            let scrolled = green(vcx, 0, 300.);
            if first.is_none() || first != scrolled || first.map(|g| g[0].0) != Some(0.) {
                failures.push(format!("{sizing} {align}: {first:?} then {scrolled:?}"));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
