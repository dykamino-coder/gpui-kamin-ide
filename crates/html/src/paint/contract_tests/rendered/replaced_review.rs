//! Final constraints and decoration of a measured replaced leaf.

use super::*;

mod constraints;

fn bounds(host: &str, attrs: &str, css: &str, sibling: &str) -> Bounds<Pixels> {
    let html = format!(
        "<!doctype html><style>body{{margin:0}}main{{{host}}}svg{{background:green;{css}}}</style><main><svg {attrs}></svg>{sibling}</main>"
    );
    quads(&html, 600., 500.)
        .into_iter()
        .find(|(_, c)| c.to_rgb() == gpui::rgb(0x008000))
        .unwrap_or_else(|| panic!("missing SVG in {html}"))
        .0
}

const GRID: &str = "display:grid;grid-template-columns:240px;grid-template-rows:160px";
const VIEW: &str = "viewBox='0 0 2 1'";

#[test]
fn grid_auto_alignment_uses_parent_items() {
    let host = format!("{GRID};justify-items:center;align-items:end");
    let rect = bounds(&host, "width='80' height='40'", "", "");
    assert_eq!(rect.origin, point(px(80.), px(120.)));
}

#[test]
fn grid_definite_width_survives_a_height_limit() {
    let rect = bounds(GRID, VIEW, "width:180px;height:auto;max-height:50px", "");
    assert_eq!(rect.size, size(px(180.), px(50.)));
}

#[test]
fn svg_viewbox_accepts_xml_whitespace() {
    let rect = bounds(
        GRID,
        "viewBox='0 0&#9;2 1'",
        "width:100px;height:min-content",
        "",
    );
    assert_eq!(rect.size, size(px(100.), px(50.)));
}

#[test]
fn flex_transfers_the_final_inner_main_size() {
    let rect = bounds(
        "display:flex;width:240px;align-items:start",
        VIEW,
        "flex:1 1 0px;min-width:0;box-sizing:border-box;padding:10px",
        "<div style='flex:0 0 80px'></div>",
    );
    assert_eq!(rect.size, size(px(160.), px(90.)));
}

#[test]
fn raster_uses_the_padding_resolved_by_the_grid() {
    let html = "<!doctype html><style>body{margin:0}main{display:grid;grid-template-columns:400px;grid-template-rows:100px}svg{width:200px;height:100px;box-sizing:border-box;padding-left:10%}</style><main><svg><rect width='100%' height='100%' fill='green'/></svg></main>";
    let painted = quads(html, 600., 300.);
    assert!(
        painted
            .iter()
            .any(|(b, _)| b.origin.x == px(40.) && b.size == size(px(160.), px(100.))),
        "{painted:?}"
    );
}

#[test]
fn explicit_ratio_survives_size_containment() {
    let rect = bounds(
        "",
        "",
        "display:block;contain:size;width:100px;height:auto;aspect-ratio:1/1",
        "",
    );
    assert_eq!(rect.size, size(px(100.), px(100.)));
}

#[test]
fn css_only_ratio_uses_available_inline_space() {
    let rect = bounds(
        "display:grid;grid-template-columns:400px;grid-template-rows:400px",
        "",
        "aspect-ratio:1/1",
        "",
    );
    assert_eq!(rect.size, size(px(400.), px(400.)));
}

const TRACK: &str = "display:grid;grid-template-columns:300px;grid-template-rows:200px";

#[test]
fn grid_max_content_limit_uses_the_opposite_preferred_size() {
    let rect = bounds(
        TRACK,
        VIEW,
        "width:200px;height:40px;max-width:max-content",
        "",
    );
    assert_eq!(rect.size, size(px(80.), px(40.)));
}

#[test]
fn flex_auto_base_ignores_the_main_axis_maximum() {
    let rect = bounds(
        "display:flex;width:300px;align-items:start",
        "",
        "flex:0 1 auto;min-width:0;max-width:100px;height:40px",
        "<div style='flex:0 1 300px;min-width:0'></div>",
    );
    assert_eq!(rect.size, size(px(100.), px(40.)));
}

#[test]
fn border_ratio_transfers_from_the_only_natural_dimension() {
    let rect = bounds(
        TRACK,
        "height='50'",
        "height:auto;width:auto;aspect-ratio:2;box-sizing:border-box;padding:10px",
        "",
    );
    assert_eq!(rect.size, size(px(140.), px(70.)));
}

#[test]
fn viewbox_requires_a_number_after_a_comma() {
    let rect = bounds("", "width='100' viewBox='0 0&#9;2 1,'", "display:block", "");
    assert_eq!(rect.size, size(px(100.), px(150.)));
}

#[test]
fn grid_fit_content_capping_uses_the_intrinsic_width() {
    let rect = bounds(
        TRACK,
        VIEW,
        "width:200px;height:40px;max-width:fit-content",
        "",
    );
    assert_eq!(rect.size, size(px(80.), px(40.)));
}

#[test]
fn grid_intrinsic_width_depends_on_the_constrained_height() {
    let rect = bounds(
        TRACK,
        "width='200' height='100'",
        "width:200px;height:40px;min-height:min-content;max-width:max-content",
        "",
    );
    assert_eq!(rect.size, size(px(200.), px(100.)));
}

#[test]
fn flex_intrinsic_probe_uses_the_constrained_height() {
    let rect = bounds(
        "display:flex;width:400px;align-items:start",
        VIEW,
        "flex:none;min-width:0;width:200px;height:100px;max-height:40px;max-width:max-content",
        "",
    );
    assert_eq!(rect.size, size(px(80.), px(40.)));
}

#[test]
fn svg_viewbox_number_must_have_digits_after_decimal_point() {
    let rect = bounds("", "width='100' viewBox='0 0&#9;2. 1'", "display:block", "");
    assert_eq!(rect.size, size(px(100.), px(150.)));
}

#[test]
fn stretch_uses_the_float_band_for_both_limits() {
    for rule in [
        "width:500px;max-width:stretch",
        "width:20px;min-width:stretch",
    ] {
        let html = format!(
            "<!doctype html><style>body{{margin:0}}</style><div style='width:400px'><div style='float:left;width:90px;height:20px'></div><div style='margin-left:100px;{rule};height:10px;background:red'></div></div>"
        );
        let rect = quads(&html, 600., 300.)
            .into_iter()
            .find(|(_, c)| c.to_rgb() == gpui::rgb(0xff0000))
            .unwrap()
            .0;
        assert_eq!(rect.size.width, px(300.), "{rule}");
    }
}
