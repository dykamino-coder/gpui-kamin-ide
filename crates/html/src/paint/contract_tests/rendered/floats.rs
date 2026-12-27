//! Float foreground stays atomic even when its measured tree is retained.

use super::{quads, top};

#[test]
fn later_float_background_covers_the_earlier_floats_inline_foreground() {
    for overflow in ["visible", "scroll"] {
        let html = format!(
            "<style>body{{margin:0}} .first{{float:left;background:red;padding:20px;\
             box-sizing:border-box;width:100px;height:100px;overflow:{overflow}}} \
             .second{{float:left;width:100px;height:100px;background:green;margin-left:-100px}} \
             span{{display:inline-block;width:50px;height:50px}}</style>\
             <div class=first><div style='height:200px;background:yellow'>\
             <span style='background:blue'></span></div></div>\
             <div class=second><span style='background:magenta'></span></div>"
        );
        let found = quads(&html, 200., 200.);
        assert_eq!(top(&found, 60., 60.).unwrap().to_rgb(), gpui::rgb(0x008000));
        assert_eq!(top(&found, 25., 25.).unwrap().to_rgb(), gpui::rgb(0xff00ff));
    }
}

#[test]
fn nested_normal_blocks_share_the_outer_float_exclusion() {
    for depth in [0, 1, 2, 3, 8, 16, 64] {
        let inner = format!(
            "{}<p><span></span><span></span><span></span><span></span></p>{}",
            "<div>".repeat(depth),
            "</div>".repeat(depth),
        );
        let html = format!(
            "<style>body,p{{margin:0}} .float{{float:right;width:100px;height:100px;\
             background:blue}} span{{display:inline-block;width:60px;height:20px;\
             vertical-align:top;background:red}} p{{font-size:0;line-height:20px}}</style>\
             <div class=float></div>{inner}"
        );
        let found = quads(&html, 200., 200.);
        let red: Vec<_> = found
            .iter()
            .filter(|(_, c)| c.to_rgb() == gpui::rgb(0xff0000))
            .map(|(b, _)| (f32::from(b.origin.x), f32::from(b.origin.y)))
            .collect();
        assert_eq!(
            red,
            vec![(0., 0.), (0., 20.), (0., 40.), (0., 60.)],
            "depth {depth}"
        );
    }
}

#[test]
fn nested_independent_context_keeps_its_own_lines_below_the_outer_float() {
    let html = "<style>body,p{margin:0}.float{float:right;width:100px;height:100px;\
                background:blue}.isolated{display:flow-root;width:200px}\
                span{display:inline-block;width:60px;height:20px;vertical-align:top;\
                background:red}p{font-size:0;line-height:20px}</style>\
                <div class=float></div><div><div class=isolated><p>\
                <span></span><span></span><span></span><span></span></p></div></div>";
    let found = quads(html, 200., 200.);
    let mut red: Vec<_> = found
        .iter()
        .filter(|(_, c)| c.to_rgb() == gpui::rgb(0xff0000))
        .map(|(b, _)| (f32::from(b.origin.y), f32::from(b.origin.x)))
        .collect();
    red.sort_by(|a, b| a.0.total_cmp(&b.0).then_with(|| a.1.total_cmp(&b.1)));
    assert_eq!(red, vec![(100., 0.), (100., 60.), (100., 120.), (120., 0.)]);
}

#[test]
fn percentages_beside_a_float_resolve_against_the_containing_block() {
    // The margin of the box is no part of the basis (CSS 2.1 §10.2, §10.4).
    for (style, width) in [
        ("width:calc(100% - 100px)", 300.),
        ("width:calc(50% + 0px)", 200.),
        ("width:min(100%, 350px)", 350.),
        ("width:max(50%, 10px)", 200.),
        ("width:50%", 200.),
        ("width:100%", 400.),
        ("width:stretch", 300.),
        ("width:-webkit-fill-available", 300.),
        ("width:stretch;max-width:50%", 200.),
        ("width:500px;max-width:stretch;max-width:100%", 400.),
        ("width:20px;min-width:100%", 400.),
        ("width:500px;max-width:stretch;margin-right:20px", 280.),
        ("width:20px;min-width:stretch;margin-right:20px", 280.),
        ("width:stretch;width:100%", 400.),
        ("width:calc(100% + 0px)", 400.),
        ("max-width:calc(50% - 20px)", 180.),
        ("max-width:25%", 100.),
        ("width:20px;min-width:calc(100% - 100px)", 300.),
        ("width:0;padding-left:10%", 40.),
        ("width:0;padding-left:calc(10% + 5px)", 45.),
    ] {
        for float in ["", "<div class=float></div>"] {
            assert_block_width(style, width, float);
        }
    }
}

#[test]
fn a_radius_without_paint_keeps_the_lines_beside_a_float() {
    let boxes = |css: &str| -> Vec<(f32, f32)> {
        let html = format!(
            "<style>body,p{{margin:0}}.float{{float:right;width:100px;height:100px}}\
             b{{display:inline-block;width:60px;height:20px;vertical-align:top;background:red}}\
             p{{font-size:0;line-height:20px}}a{{{css}}}</style>\
             <div class=float></div><p><b></b><a>x</a><b></b><b></b></p>"
        );
        let found = quads(&html, 200., 200.);
        let red = found
            .iter()
            .filter(|(_, c)| c.to_rgb() == gpui::rgb(0xff0000));
        red.map(|(b, _)| (f32::from(b.origin.x), f32::from(b.origin.y)))
            .collect()
    };
    let beside = vec![(0., 0.), (0., 20.), (0., 40.)];
    assert_eq!(boxes(""), beside);
    assert_eq!(boxes("border-radius:2px"), beside);
    assert_eq!(boxes("border-radius:50%"), beside);
}

fn assert_block_width(style: &str, width: f32, float: &str) {
    let html = format!(
        "<style>body{{margin:0}}.float{{float:left;width:90px;height:20px}}\
                 .box{{height:10px;margin-left:100px;background:red}}</style>\
                 <div style='width:400px'>{float}<div class=box style='{style}'></div></div>"
    );
    let found = quads(&html, 500., 100.);
    let red: Vec<_> = found
        .iter()
        .filter(|(_, c)| c.to_rgb() == gpui::rgb(0xff0000))
        .map(|(b, _)| (f32::from(b.origin.x), f32::from(b.size.width)))
        .collect();
    assert_eq!(red, vec![(100., width)], "{style} {float}");
}

#[test]
fn sizing_basis_minimum_stretch_beside_float() {
    assert_block_width(
        "width:20px;min-width:stretch",
        300.,
        "<div class=float></div>",
    );
}

#[test]
fn sizing_basis_maximum_stretch_beside_float() {
    assert_block_width(
        "width:500px;max-width:stretch",
        300.,
        "<div class=float></div>",
    );
}

#[test]
fn sizing_basis_minimum_stretch_in_block() {
    assert_block_width("width:20px;min-width:stretch", 300., "");
}

#[test]
fn sizing_basis_maximum_stretch_in_block() {
    assert_block_width("width:500px;max-width:stretch", 300., "");
}

#[test]
fn frame_basis_float_minimum_stretch() {
    assert_block_width("float:left;width:20px;min-width:stretch", 300., "");
}

#[test]
fn frame_basis_float_maximum_stretch() {
    assert_block_width("float:left;width:500px;max-width:stretch", 300., "");
}
