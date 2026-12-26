//! `align-self` reaches only flex items, grid items and absolutely-positioned
//! boxes (css-align-3 §6.1); block layout keeps its own placement of a
//! block-level box whatever the author wrote.

use super::quads;

/// The left edge of the green box.
fn green_x(html: &str) -> f32 {
    let found = quads(html, 200., 100.);
    let green: Vec<_> = found
        .iter()
        .filter(|(_, c)| c.to_rgb() == gpui::rgb(0x008000))
        .map(|(b, _)| f32::from(b.origin.x))
        .collect();
    assert_eq!(green.len(), 1, "one green box in {html}");
    green[0]
}

fn page(container: &str, item: &str) -> String {
    format!(
        "<style>body{{margin:0}} i{{display:block;width:50px;height:10px;\
         background:green}}</style><div style='{container}'><i style='{item}'></i></div>"
    )
}

#[test]
fn a_block_in_block_flow_ignores_the_authored_align_self() {
    for item in [
        "",
        "align-self:flex-end",
        "align-self:center",
        "align-self:end",
    ] {
        assert_eq!(green_x(&page("", item)), 0., "{item}");
    }
}

#[test]
fn block_layout_keeps_its_rtl_placement_under_an_authored_align_self() {
    // An overflow-capable fixed-width block of rtl flow stands at the right
    // edge (CSS 2.1 §10.3.3); `align-self` does not move it.
    for item in ["", "align-self:flex-start", "align-self:center"] {
        assert_eq!(green_x(&page("direction:rtl", item)), 150., "{item}");
    }
}

#[test]
fn a_flex_item_uses_the_authored_align_self() {
    let column = "display:flex;flex-direction:column";
    assert_eq!(green_x(&page(column, "align-self:flex-end")), 150.);
    assert_eq!(green_x(&page(column, "align-self:center")), 75.);
    let inherited = format!("{column};align-self:flex-end");
    assert_eq!(green_x(&page(&inherited, "align-self:inherit")), 150.);
}

#[test]
fn a_statically_placed_box_keeps_its_used_margin() {
    // CSS 2.1 §10.3.7: the static position is of the margin edge, and a
    // percentage margin resolves against the containing block (§8.3).
    for (direction, margin, x) in [
        ("ltr", "margin-left:20px", 20.),
        ("ltr", "margin-left:10%", 20.),
        ("ltr", "margin-left:calc(50% - 25px)", 75.),
        ("rtl", "", 150.),
        ("rtl", "margin-right:20px", 130.),
        ("rtl", "margin-right:10%", 130.),
        ("rtl", "margin-left:20px", 150.),
    ] {
        let html = page(
            &format!("position:relative;direction:{direction}"),
            &format!("display:none'></i><div><i style='position:absolute;{margin}"),
        );
        assert_eq!(green_x(&html), x, "{direction} {margin}");
    }
}
