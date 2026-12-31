//! Paint groups of in-flow blocks beside a float (CSS 2.1 Appendix E;
//! CSS Masking 1 §clipping-paths; Compositing 1 §mix-blend-mode).

use super::grouped;

const RED: u32 = 0xff0000;
const BLUE: u32 = 0x0000ff;

/// Quads of the block (red) and of the float (blue) in paint order.
fn painted(block: &str, float: &str) -> Vec<(gpui::Bounds<gpui::Pixels>, u32, usize)> {
    let html = format!(
        "<style>html{{background:white}} body{{margin:0}} \
         i{{float:right;width:80px;height:40px;background:blue;{float}}}\
         .block{{height:60px;background:red;{block}}}</style>\
         <i></i><div class=block></div>"
    );
    grouped(&html, 200., 200.)
        .into_iter()
        .filter_map(|(bounds, color, group)| {
            [RED, BLUE]
                .into_iter()
                .find(|&c| color.alpha(1.).to_rgb() == gpui::rgb(c))
                .map(|c| (bounds, c, group))
        })
        .collect()
}

fn order(block: &str) -> Vec<u32> {
    painted(block, "").into_iter().map(|(_, c, _)| c).collect()
}

#[test]
fn effects_of_a_block_beside_a_float_are_those_of_the_block_alone() {
    for style in [
        "clip-path:polygon(60px 0,70% 0,65% 100%,0 100%)",
        "clip-path:inset(10px 60px)",
        "clip-path:circle(20px)",
        "mask-image:linear-gradient(90deg,#000,transparent)",
        "mix-blend-mode:multiply",
        "filter:blur(1px)",
        "opacity:.4",
        "transform:translate(20px,6px)",
        "position:relative;left:10px;top:5px;clip-path:circle(20px)",
        "position:relative;right:10%;bottom:5px;clip-path:inset(10px 60px)",
        "position:relative;left:calc(10% + 3px);top:50%;opacity:.4",
        "position:relative;left:9px;translate:4px 3px;filter:blur(1px)",
    ] {
        let alone = painted(style, "display:none");
        let beside: Vec<_> = painted(style, "")
            .into_iter()
            .filter(|&(_, color, _)| color == RED)
            .collect();
        assert!(!alone.is_empty(), "{style}");
        assert_eq!(beside, alone, "{style}");
    }
}

#[test]
fn a_positioned_block_or_a_stacking_context_is_painted_over_the_float() {
    assert_eq!(order(""), [RED, BLUE], "a plain block is under the float");
    for style in [
        "opacity:.4",
        "transform:translate(2px,2px)",
        "filter:blur(1px)",
        "mix-blend-mode:multiply",
        "clip-path:inset(1px)",
        "position:relative;z-index:1",
        "position:relative",
        "position:relative;top:1px",
    ] {
        assert_eq!(order(style), [BLUE, RED], "{style}");
    }
}

/// Percentages of a box in a narrower block beside a float are those of the
/// same box without the float: they refer to that block, not to the host.
#[test]
fn percentages_in_a_nested_block_refer_to_that_block() {
    let red = |body: &str, float: &str| -> Vec<_> {
        let html = format!(
            "<style>html{{background:white}} body{{margin:0}} \
             i{{float:right;width:1px;height:50px;{float}}} .n{{width:100px;height:80px}} \
             .r{{height:10px;background:red}}</style><i></i><div class=n>{body}</div>"
        );
        grouped(&html, 200., 200.)
            .into_iter()
            .filter(|(_, color, _)| color.alpha(1.).to_rgb() == gpui::rgb(RED))
            .map(|(bounds, _, _)| bounds)
            .collect()
    };
    let float = "<b style='float:left;width:9px;height:4px'></b>";
    for style in [
        "position:relative;left:50%;width:10px",
        "position:relative;right:-10%;top:25%;width:10px",
        "position:relative;left:calc(10% + 3px);width:50%",
        "margin-left:10%;padding-left:20%;width:30%",
        "transform:translateX(50%);width:40%",
        "padding:10%",
    ] {
        for body in [
            format!("<div class=r style='{style}'></div>"),
            // The box holds a float itself, or lies one block deeper.
            format!("<div class=r style='{style}'>{float}</div>"),
            format!(
                "<div style='width:60%'>{float}<div class=r style='{style}'>{float}</div></div>"
            ),
        ] {
            let alone = red(&body, "display:none");
            assert_eq!(alone.len(), 1, "{body}");
            assert_eq!(red(&body, ""), alone, "{body}");
        }
    }
    let half = red(
        "<div class=r style='position:relative;left:50%;width:10px'></div>",
        "",
    );
    assert_eq!(half[0].origin.x, gpui::px(50.));
}

/// The bottom layer lies over the first fill of the frame, the canvas.
#[test]
fn a_negative_level_beside_a_float_stays_under_it() {
    assert_eq!(order("position:relative;z-index:-1"), [RED, BLUE]);
}

/// The red and blue boxes of `body`, all of it beside a narrow float, in
/// paint order.
fn beside(body: &str) -> Vec<(gpui::Bounds<gpui::Pixels>, u32)> {
    let html = format!(
        "<style>html{{background:white}} body{{margin:0}} \
         i{{float:right;width:1px;height:50px}} .r,.b{{height:20px}} \
         .r{{background:red}} .b{{background:blue;margin-top:-10px}}</style><i></i>{body}"
    );
    grouped(&html, 200., 200.)
        .into_iter()
        .filter_map(|(bounds, color, _)| {
            [RED, BLUE]
                .into_iter()
                .find(|&c| color.alpha(1.).to_rgb() == gpui::rgb(c))
                .map(|c| (bounds, c))
        })
        .collect()
}

fn colors(body: &str) -> Vec<u32> {
    beside(body).into_iter().map(|(_, color)| color).collect()
}

#[test]
fn blocks_beside_a_float_are_ordered_by_their_levels() {
    let pair = |r: &str, b: &str| {
        format!("<div class=r style='{r}'></div><div class=b style='{b}'></div>")
    };
    let level = |z: &str| format!("position:relative;z-index:{z}");
    for context in ["", "isolation:isolate", "opacity:.9"] {
        for (r, b, expected) in [
            (level("2"), level("1"), [BLUE, RED]),
            (level("1"), level("2"), [RED, BLUE]),
            (level("2"), level("2"), [RED, BLUE]),
            (level("1"), level("auto"), [BLUE, RED]),
            (level("1"), String::new(), [BLUE, RED]),
            (String::new(), level("-1"), [BLUE, RED]),
            (level("-1"), level("-2"), [BLUE, RED]),
            (level("-1"), level("-1"), [RED, BLUE]),
        ] {
            let body = pair(&r, &b);
            let body = if context.is_empty() {
                body
            } else {
                format!("<div style='{context}'>{body}</div>")
            };
            assert_eq!(colors(&body), expected, "{context}: {r} | {b}");
        }
    }
}

/// Boxes of the root context on either side of the band share its levels.
#[test]
fn a_level_beside_a_float_is_compared_with_boxes_out_of_the_band() {
    let absolute = |z: i32| {
        format!(
            "<div class=b style='position:absolute;top:0;left:0;width:20px;margin:0;z-index:{z}'></div>"
        )
    };
    let block = "<div class=r style='position:relative;z-index:2'></div>";
    for (z, expected) in [(1, [BLUE, RED]), (3, [RED, BLUE])] {
        let absolute = absolute(z);
        assert_eq!(
            colors(&format!("{absolute}{block}")),
            expected,
            "before, {z}"
        );
        assert_eq!(
            colors(&format!("{block}{absolute}")),
            expected,
            "after, {z}"
        );
    }
}
