//! How far a scroller reaches into content that layout clips or places past
//! its box (CSS Overflow 3 §2.2, §3.2): a clipped child adds its overflow
//! clip edge (`overflow-clip-margin`, paint containment), not its content;
//! layout containment adds only the child's box; overflow columns of a
//! multicol container and a line longer than its box are reached to their
//! end in either direction; grid lanes follow the rule of every other
//! producer.

use super::scroll_axes_tests::{BOX, PAD, SQUARE, each_mode, green, scroller, wheel_to_far_end};
use super::tests::{frame, open};
use gpui::TestAppContext;

/// The painted opaque green box of `length` on the x axis of the page
/// `html`, before and after a wheel to the far end: (start, end) along x.
fn reach(cx: &mut TestAppContext, html: &str, length: f32) -> Option<((f32, f32), (f32, f32))> {
    let mut app = cx.clone();
    let (_, vcx) = open(&mut app, html);
    frame(vcx);
    let first = green(vcx, 0, length)?[0];
    wheel_to_far_end(vcx);
    let last = green(vcx, 0, length)?[0];
    Some((first, last))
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

/// Review 1319 rev9: a child that clips its overflow contributes up to its
/// overflow clip edge, as Blink's `ScrollableOverflowForPropagation` does:
/// the overflow clip margin past its padding box when it clips both axes
/// (`overflow: clip`, paint containment), its own box otherwise, and only
/// its box under layout containment; a visible child contributes all.
#[gpui::test]
fn a_clipped_child_reaches_its_overflow_clip_edge(cx: &mut TestAppContext) {
    let mut failures = Vec::new();
    for (clip, reach_px) in [
        ("overflow:clip;overflow-clip-margin:30px", 330.),
        ("contain:paint;overflow-clip-margin:30px", 330.),
        ("overflow:clip", 300.),
        ("contain:layout", 300.),
        ("", 600.),
    ] {
        let content = format!(
            "<div style='width:300px;height:300px;{clip}'>\
             <div style='width:600px;height:600px;background:#0f0'></div></div>"
        );
        let html = scroller("horizontal-tb", "ltr", "block", &content);
        let Some((first, last)) = reach(cx, &html, 600.) else {
            failures.push(format!("{clip:?}: the green box is not painted"));
            continue;
        };
        // Scrolled to the far end, the reach plus the end padding ends at
        // the box's end: the content moved by the range.
        let range = PAD + reach_px + PAD - BOX;
        let moved = first.0 - last.0;
        if (first.0 - PAD).abs() > 0.5 || (moved - range).abs() > 0.5 {
            failures.push(format!(
                "{clip:?}: starts at {}, scrolled {moved}, expected {range}",
                first.0
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Review 1319 rev9: the overflow columns of a multicol container inside a
/// scroller are reached to their end (eight 100px columns of a 200px wide
/// container: the last one ends at the end padding).
#[gpui::test]
fn overflow_columns_of_a_multicol_scroll_to_their_end(cx: &mut TestAppContext) {
    let blocks = "<div style='height:100px;background:#00f'></div>".repeat(7);
    let content = format!(
        "<div style='width:200px;height:100px;column-width:100px;column-gap:0;\
         column-fill:auto'>{blocks}<div style='height:100px;background:#0f0'></div></div>"
    );
    let html = scroller("horizontal-tb", "ltr", "block", &content);
    // The last column lies outside the scrollport at first and is not
    // painted; scrolled to the far end it ends at the end padding.
    let mut app = cx.clone();
    let (_, vcx) = open(&mut app, &html);
    frame(vcx);
    wheel_to_far_end(vcx);
    let last = green(vcx, 0, 100.).map(|g| g[0]);
    assert!(
        last.is_some_and(|(_, end)| (end - (BOX - PAD)).abs() < 0.5),
        "the last column at the far end: {last:?}, expected to end at {}",
        BOX - PAD
    );
}

/// Review 1319 rev9: a word longer than its scroller, without atoms, starts
/// at the start padding and ends at the end padding in either direction.
#[gpui::test]
fn a_long_word_scrolls_from_padding_to_padding_in_either_direction(cx: &mut TestAppContext) {
    let mut failures = Vec::new();
    for dir in ["ltr", "rtl"] {
        let word = format!(
            "<span style='background:#0f0;font:20px monospace'>{}</span>",
            "x".repeat(50)
        );
        let html = scroller("horizontal-tb", dir, "block", &word);
        let mut app = cx.clone();
        let (_, vcx) = open(&mut app, &html);
        frame(vcx);
        // The word's width is the font's: find it by its colour alone.
        let width = widest_green(vcx);
        let Some(first) = green(vcx, 0, width).map(|g| g[0]) else {
            failures.push(format!("{dir}: the word is not painted"));
            continue;
        };
        wheel_to_far_end(vcx);
        let last = green(vcx, 0, width).map_or((f32::NAN, f32::NAN), |g| g[0]);
        let (start, end) = match dir {
            "ltr" => (first.0, BOX - last.1),
            _ => (BOX - first.1, last.0),
        };
        if (start - PAD).abs() > 0.5 || (end - PAD).abs() > 0.5 {
            failures.push(format!(
                "{dir}: start padding {start}, end padding {end} (word {width}px)"
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// The width of the widest opaque green quad painted.
fn widest_green(cx: &mut gpui::VisualTestContext) -> f32 {
    cx.update(|window, _| {
        let s = window.scale_factor();
        window
            .painted_quads()
            .into_iter()
            .filter(|q| {
                let fill = format!("{:?}", q.background);
                fill.contains("h: 0.33333334") && fill.contains("a: 1.0")
            })
            .map(|q| q.bounds.size.width.0 / s)
            .fold(0., f32::max)
    })
}
