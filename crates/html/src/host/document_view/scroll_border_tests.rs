//! Borders of the boxes between a scroller and its content count in its
//! range (CSS Overflow 3 §2.2; Blink `ScrollableOverflow` is in border-box
//! coordinates): a child's scrollable overflow is measured from its padding
//! box, which lies its start border inside the border box layout places, on
//! whichever physical side the start of each axis is.

use super::scroll_axes_tests::{
    BOX, MODES, PAD, SQUARE, green, scroller, wheel_to_far_end,
};
use super::tests::{frame, open};
use gpui::TestAppContext;

const BORDER: f32 = 10.;

/// Review 1319 rev18, point 1: a 500px square in a 100px box with a 10px
/// border starts the start padding and the start border inside the
/// scroller's start edge, and scrolled to the far end it ends the end
/// padding inside the end edge, on both axes in every mode.
#[gpui::test]
fn content_in_a_bordered_box_scrolls_past_its_border_in_every_mode(cx: &mut TestAppContext) {
    let content = format!(
        "<div style='width:100px;height:100px;border:{BORDER}px solid #00f;flex:none'>\
         {SQUARE}</div>"
    );
    let mut failures = Vec::new();
    for (mode, dir, reversed) in MODES {
        let html = scroller(mode, dir, "block", &content);
        let mut app = cx.clone();
        let (_, vcx) = open(&mut app, &html);
        frame(vcx);
        let Some(first) = green(vcx, 0, 500.) else {
            failures.push(format!("{mode} {dir}: the square is not painted"));
            continue;
        };
        wheel_to_far_end(vcx);
        let last = green(vcx, 0, 500.).unwrap_or([(f32::NAN, f32::NAN); 2]);
        for axis in 0..2 {
            let (start, end) = match reversed[axis] {
                false => (first[axis].0, BOX - last[axis].1),
                true => (BOX - first[axis].1, last[axis].0),
            };
            if (start - PAD - BORDER).abs() > 0.5 || (end - PAD).abs() > 0.5 {
                failures.push(format!(
                    "{mode} {dir} {}: start {start} (expected {}), end padding {end}",
                    ["x", "y"][axis],
                    PAD + BORDER
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

/// Review 1319 rev18, point 1: the overflow clip edge of a bordered box that
/// clips is its padding box grown by its `overflow-clip-margin`, so the
/// scroller reaches the start border, the padding box and the margin past
/// it: 10 + 300 + 30px from the box's border-box start, either direction.
#[gpui::test]
fn a_bordered_clipped_box_reaches_its_clip_edge_in_either_direction(cx: &mut TestAppContext) {
    let content = format!(
        "<div style='width:300px;height:300px;border:{BORDER}px solid #00f;\
         overflow:clip;overflow-clip-margin:30px'>\
         <div style='width:600px;height:600px;background:#0f0'></div></div>"
    );
    let reach = BORDER + 300. + 30.;
    let mut failures = Vec::new();
    for dir in ["ltr", "rtl"] {
        let html = scroller("horizontal-tb", dir, "block", &content);
        let mut app = cx.clone();
        let (_, vcx) = open(&mut app, &html);
        frame(vcx);
        // The square is clipped to its box's clip edge: find it by height.
        let Some(first) = green(vcx, 1, 330.).or_else(|| green(vcx, 1, 600.)) else {
            failures.push(format!("{dir}: the square is not painted"));
            continue;
        };
        wheel_to_far_end(vcx);
        let last = green(vcx, 1, 330.)
            .or_else(|| green(vcx, 1, 600.))
            .unwrap_or([(f32::NAN, f32::NAN); 2]);
        let range = PAD + reach + PAD - BOX;
        let moved = match dir {
            "ltr" => first[0].0 - last[0].0,
            _ => last[0].1 - first[0].1,
        };
        if (moved - range).abs() > 0.5 {
            failures.push(format!("{dir}: scrolled {moved}, expected {range}"));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
