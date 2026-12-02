//! A block-level absolutely positioned box stands at its static position right after
//! layout: its containing block places it at the block strut in its own positioning pass
//! (css-position-3 §static-position rectangle), on every axis and through relayout.

use super::scroll_axes_tests::green;
use super::tests::{frame, open};
use gpui::TestAppContext;

const SPACER: &str = "<div style='height:30px;width:30px'></div>";

fn abs(extra: &str) -> String {
    format!("<div style='position:absolute;width:40px;height:20px;background:#0f0;{extra}'></div>")
}

fn cb(style: &str, content: &str) -> String {
    format!(
        "<body style='margin:0'><div style='position:relative;width:300px;height:200px;\
         padding:10px;{style}'>{content}</div></body>"
    )
}

/// The painted origin of the 40px-wide green box (or of the `width`-wide one).
fn origin(cx: &mut TestAppContext, html: &str, width: f32) -> Option<(f32, f32)> {
    let mut app = cx.clone();
    let (_, vcx) = open(&mut app, html);
    frame(vcx);
    green(vcx, 0, width).map(|at| (at[0].0, at[1].0))
}

fn expect(cx: &mut TestAppContext, cases: &[(&str, String, f32, (f32, f32))]) {
    let failures: Vec<String> = cases
        .iter()
        .filter_map(|(case, html, width, want)| match origin(cx, html, *width) {
            Some(at) if (at.0 - want.0).abs() <= 0.5 && (at.1 - want.1).abs() <= 0.5 => None,
            got => Some(format!("{case}: {got:?}, expected {want:?}")),
        })
        .collect();
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[gpui::test]
fn a_static_position_block_is_placed_in_layout_on_every_axis(cx: &mut TestAppContext) {
    let after = |extra: &str| format!("{SPACER}{}", abs(extra));
    expect(
        cx,
        &[
            // Margins move the box off its static position (CSS 2.1 §10.3.7).
            ("ltr", cb("", &after("margin-left:5px")), 40., (15., 40.)),
            // `right` takes the static position: the box stands on the end by its right edge.
            ("rtl", cb("direction:rtl", &after("")), 40., (270., 40.)),
            // The block flow runs leftwards from the right edge of a vertical-rl box.
            ("vertical-rl", cb("writing-mode:vertical-rl", &after("")), 40., (240., 10.)),
            ("vertical-lr", cb("writing-mode:vertical-lr", &after("")), 40., (40., 10.)),
            // Nested and anonymous boxes between the box and its containing block; the
            // percentage resolves against the containing block's padding box (320px).
            (
                "nested",
                cb("", &format!("<div style='padding:7px'>{SPACER}{}</div>", abs("width:50%"))),
                160.,
                (17., 47.),
            ),
            // An inline-level box in an rtl line with only `top` set: `right` takes the static
            // point after the inline-block, the box stands on it by its right edge.
            (
                "rtl point in a line",
                cb(
                    "direction:rtl",
                    "<div style='display:inline-block;width:30px;height:30px'></div><span \
                     style='position:absolute;top:5px;display:inline-block;width:40px;\
                     height:20px;background:#0f0'></span>",
                ),
                40.,
                (240., 5.),
            ),
            // A fixed box whose containing block is a transformed ancestor.
            (
                "fixed in transform",
                format!(
                    "<body style='margin:0'><div style='transform:translateX(0);width:300px;\
                     height:200px;padding:10px'>{SPACER}<div style='position:fixed;width:40px;\
                     height:20px;background:#0f0'></div></div></body>"
                ),
                40.,
                (10., 40.),
            ),
        ],
    );
}

/// The position follows every relayout synchronously, with no paint-time step: the flow
/// before the box changes, the containing block resizes, an inset is set, a box is removed.
#[gpui::test]
fn the_static_position_follows_relayout(cx: &mut TestAppContext) {
    let (view, vcx) = open(cx, &cb("", &format!("{SPACER}{}", abs(""))));
    frame(vcx);
    let at = |vcx: &mut gpui::VisualTestContext, html: Option<String>| {
        if let Some(html) = html {
            vcx.update(|_, cx| {
                view.update(cx, |view, cx| {
                    view.document.update(&html, "").unwrap();
                    cx.notify();
                })
            });
        }
        frame(vcx);
        green(vcx, 0, 40.).map(|at| (at[0].0, at[1].0))
    };
    assert_eq!(at(vcx, None), Some((10., 40.)));
    let taller = "<div style='height:60px'></div>";
    assert_eq!(at(vcx, Some(cb("", &format!("{taller}{}", abs(""))))), Some((10., 70.)));
    assert_eq!(
        at(vcx, Some(cb("padding:20px", &format!("{taller}{}", abs(""))))),
        Some((20., 80.))
    );
    assert_eq!(at(vcx, Some(cb("", &format!("{taller}{}", abs("top:5px"))))), Some((10., 5.)));
    assert_eq!(at(vcx, Some(cb("", &abs("")))), Some((10., 10.)));
}
