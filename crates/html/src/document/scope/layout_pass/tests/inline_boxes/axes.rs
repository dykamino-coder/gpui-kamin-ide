//! Inline ownership and content-order pieces survive each physical writing axis.

use super::query;
use gpui::{Bounds, Pixels, TestAppContext};

const MODES: [&str; 5] = [
    "horizontal-tb",
    "vertical-rl",
    "vertical-lr",
    "sideways-rl",
    "sideways-lr",
];

fn flow(mode: &str, text: &str) -> String {
    format!("<div style='writing-mode:{mode};width:120px;height:120px'>{text}</div>")
}

fn coordinates(rects: &[Bounds<Pixels>]) -> Vec<[i32; 4]> {
    rects
        .iter()
        .map(|r| {
            [r.origin.x, r.origin.y, r.size.width, r.size.height]
                .map(|v| (f32::from(v) * 1000.).round() as i32)
        })
        .collect()
}

#[gpui::test]
fn own_inline_boxes_have_exact_coordinates_on_every_axis(cx: &mut TestAppContext) {
    // The deterministic font advances 9.6px; ascent+descent is 20.8px.
    // Half-leading is -0.4px in a 20px line. The containing box is 120px square.
    let expected = [
        [0, -400, 28800, 20800],
        [99600, 0, 20800, 28800],
        [-400, 0, 20800, 28800],
        [99600, 0, 20800, 28800],
        [-400, 91200, 20800, 28800],
    ];
    let actual: Vec<_> = MODES
        .iter()
        .map(|mode| coordinates(&query(cx, &flow(mode, "<span id='subject'>abc</span>"))))
        .collect();
    assert_eq!(actual, expected.map(|r| vec![r]));
    for mode in MODES {
        let plain = query(cx, &flow(mode, "<span id='subject'>abc</span>"));
        let nested = query(
            cx,
            &flow(
                mode,
                "<span id='subject'>a<b style='font-weight:normal'>b</b>c</span>",
            ),
        );
        assert_eq!(coordinates(&nested), coordinates(&plain), "{mode}");
    }
}

#[gpui::test]
fn bidi_parts_match_owned_runs_in_content_order_on_every_axis(cx: &mut TestAppContext) {
    for mode in MODES {
        let actual = query(cx, &flow(mode, "<span id='subject'>abc אבג def</span>"));
        let mut expected = Vec::new();
        for part in 0..3 {
            let runs = ["abc ", "אבג", " def"];
            let text = runs
                .iter()
                .enumerate()
                .map(|(i, text)| {
                    if i == part {
                        format!("<span id='subject'>{text}</span>")
                    } else {
                        format!("<span>{text}</span>")
                    }
                })
                .collect::<String>();
            expected.extend(query(cx, &flow(mode, &text)));
        }
        assert_eq!(actual.len(), 3, "{mode}: {actual:?}");
        assert_eq!(coordinates(&actual), coordinates(&expected), "{mode}");
    }
}

#[gpui::test]
fn empty_inline_border_expands_its_own_axes(cx: &mut TestAppContext) {
    for mode in MODES {
        let empty = query(cx, &flow(mode, "a<span id='subject'></span>c"));
        let border = query(
            cx,
            &flow(
                mode,
                "a<span id='subject' style='border:2px solid red'></span>c",
            ),
        );
        assert_eq!(empty.len(), 1, "{mode}");
        assert_eq!(border.len(), 1, "{mode}");
        let a = coordinates(&empty)[0];
        let b = coordinates(&border)[0];
        assert_eq!(
            [b[2] - a[2], b[3] - a[3]],
            [4000, 4000],
            "{mode}: empty={a:?}, border={b:?}"
        );
        assert_eq!(
            if mode == "horizontal-tb" { a[2] } else { a[3] },
            0,
            "{mode}"
        );
    }
}
