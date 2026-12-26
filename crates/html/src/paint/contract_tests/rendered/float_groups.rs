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

/// The bottom layer lies over the first fill of the frame, the canvas.
#[test]
fn a_negative_level_beside_a_float_stays_under_it() {
    assert_eq!(order("position:relative;z-index:-1"), [RED, BLUE]);
}
