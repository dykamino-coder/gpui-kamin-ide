//! Final constraints and decoration of a measured replaced leaf.

use super::*;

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
