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

#[test]
fn grid_intrinsic_height_cap_uses_the_limited_auto_width() {
    for keyword in ["max-content", "fit-content", "min-content"] {
        let css = format!("width:auto;max-width:100px;height:200px;max-height:{keyword}");
        let rect = bounds(
            "display:grid;grid-template-columns:300px;grid-template-rows:240px",
            NATURAL,
            &css,
            "",
        );
        assert_eq!(rect.size, size(px(100.), px(50.)), "{keyword}");
    }
}

#[test]
fn grid_intrinsic_height_floor_sees_the_auto_width_minimum() {
    let css = "width:auto;min-width:260px;height:20px;min-height:min-content";
    assert_eq!(
        bounds(TRACK, NATURAL, css, "").size,
        size(px(260.), px(130.))
    );
}

fn absolute_rect(host: i32, line: &str, css: &str) -> Bounds<Pixels> {
    let html = format!(
        "<!doctype html><style>body{{margin:0}}div{{position:relative;width:{host}px}}span{{position:relative}}svg{{position:absolute;width:12px;height:12px;background:green;{css}}}</style><div>{line}</div>"
    );
    quads(&html, 600., 300.)
        .into_iter()
        .find(|(_, c)| c.to_rgb() == gpui::rgb(0x008000))
        .unwrap_or_else(|| panic!("missing SVG in {html}"))
        .0
}

#[test]
fn inline_absolute_percentage_edges_use_the_containing_block() {
    let line = "x<svg></svg>y";
    for css in [
        "margin-left:10%",
        "margin-left:calc(10% + 5px)",
        "margin-left:min(10%,60px)",
    ] {
        let x = |w| absolute_rect(w, line, css).origin.x;
        assert_eq!(x(400) - x(200), px(20.), "{css}");
    }
    let width = |w| absolute_rect(w, line, "padding-left:10%").size.width;
    assert_eq!(width(400) - width(200), px(20.));
}

#[test]
fn inline_containing_block_survives_negative_stacking() {
    let origin = |z| {
        absolute_rect(
            400,
            "xxxx<span>ab<svg></svg></span>",
            &format!("left:0;top:0;z-index:{z}"),
        )
        .origin
    };
    let expected = origin(0);
    assert!(expected.x > px(0.), "{expected:?}");
    assert_eq!(origin(-1), expected);
    assert_eq!(origin(1), expected);
}
