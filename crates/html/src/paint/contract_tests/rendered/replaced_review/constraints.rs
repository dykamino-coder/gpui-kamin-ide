//! Dependencies between intrinsic limits, percentage bases and effective zoom.

use super::*;

const NATURAL: &str = "width='200' height='100'";

#[test]
fn grid_inline_cap_uses_the_limited_auto_height() {
    for keyword in ["max-content", "fit-content", "min-content"] {
        let rule = format!("width:200px;height:auto;max-height:40px;max-width:{keyword}");
        assert_eq!(
            bounds(TRACK, NATURAL, &rule, "").size,
            size(px(80.), px(40.)),
            "{keyword}"
        );
    }
}

#[test]
fn intrinsic_floor_transfers_min_height_through_the_content_box() {
    let rule = "width:60px;height:auto;min-height:80px;min-width:min-content;box-sizing:border-box;padding:10px";
    assert_eq!(
        bounds(TRACK, NATURAL, rule, "").size,
        size(px(140.), px(80.))
    );
}

fn inline_absolute(host: i32, rule: &str) -> gpui::Size<Pixels> {
    let html = format!(
        "<!doctype html><style>body{{margin:0}}div{{position:relative;width:{host}px;height:100px}}svg{{position:absolute;background:green;{rule}}}</style><div>x<svg></svg>y</div>"
    );
    quads(&html, 600., 500.)
        .into_iter()
        .find(|(_, c)| c.to_rgb() == gpui::rgb(0x008000))
        .unwrap_or_else(|| panic!("missing SVG in {html}"))
        .0
        .size
}

#[test]
fn inline_absolute_percentage_retains_the_inline_origin() {
    let html = "<!doctype html><style>body{margin:0}div{position:relative;width:200px}svg{position:absolute;background:green;width:50%;height:10px}</style><div>x<svg></svg>y</div>";
    let painted = quads(html, 600., 500.);
    let rect = painted
        .iter()
        .find(|(_, c)| c.to_rgb() == gpui::rgb(0x008000))
        .unwrap()
        .0;
    assert_eq!(rect.size, size(px(100.), px(10.)));
    assert!(rect.origin.x > px(0.), "{rect:?}");
}

#[test]
fn inline_absolute_calc_uses_the_positioning_block() {
    for w in [200, 400] {
        let actual = inline_absolute(w, "width:calc(50% - 10px);height:10px");
        assert_eq!(actual, size(px(w as f32 / 2. - 10.), px(10.)));
    }
}

#[test]
fn inline_absolute_math_uses_the_positioning_block() {
    for (w, expected) in [(200, 100.), (400, 150.)] {
        let actual = inline_absolute(w, "width:min(50%,150px);height:10px");
        assert_eq!(actual, size(px(expected), px(10.)));
    }
}

#[test]
fn inline_absolute_limits_need_both_percentage_bases() {
    let rule = "width:240px;max-width:min(50%,150px);height:5px;min-height:calc(40% - 10px)";
    assert_eq!(inline_absolute(200, rule), size(px(100.), px(30.)));
}

const WIDE: &str = "display:grid;grid-template-columns:800px;grid-template-rows:500px";

#[test]
fn zoom_scales_each_default_dimension() {
    for (attrs, w, h) in [
        ("", 600., 300.),
        ("width='100'", 200., 300.),
        ("height='60'", 600., 120.),
    ] {
        assert_eq!(
            bounds(WIDE, attrs, "zoom:2", "").size,
            size(px(w), px(h)),
            "{attrs}"
        );
    }
    assert_eq!(
        bounds(WIDE, "", "zoom:0.5", "").size,
        size(px(150.), px(75.))
    );
}

#[test]
fn zoom_preserves_the_available_size_for_a_ratio_only_svg() {
    assert_eq!(
        bounds(TRACK, VIEW, "zoom:2", "").size,
        size(px(300.), px(150.))
    );
}
