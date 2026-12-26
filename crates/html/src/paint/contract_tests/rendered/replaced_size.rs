//! Geometry of the painted replaced box under actual layout constraints.

use super::*;

fn check(tag: &str, host: &str, css: &str, expected: (f32, f32)) {
    if let Some(error) = mismatch(tag, host, css, expected) {
        panic!("{tag} {error}");
    }
}

fn mismatch(tag: &str, host: &str, css: &str, expected: (f32, f32)) -> Option<String> {
    let html = format!(
        "<!doctype html><style>body{{margin:0}}main{{width:240px;height:160px;{host}}}main>*{{background:green;{css}}}</style><main>{tag}</main>"
    );
    let boxes: Vec<_> = quads(&html, 600., 500.)
        .into_iter()
        .filter(|(_, c)| c.to_rgb() == gpui::rgb(0x008000))
        .map(|(b, _)| (f32::from(b.size.width), f32::from(b.size.height)))
        .collect();
    (boxes != [expected]).then(|| format!("{host} {css} got {boxes:?}, expected {expected:?}"))
}

const SVG: &str = "<svg viewBox='0 0 2 1'></svg>";

#[test]
fn svg_layout_matrix() {
    let mut failures = Vec::new();
    for (host, position) in [
        ("display:flex;align-items:start", ""),
        (
            "display:grid;grid-template-columns:240px;grid-template-rows:160px",
            "",
        ),
        ("", "float:left;"),
        ("", ""),
        ("display:table-cell", ""),
        ("position:relative", "position:absolute;left:0;top:0;"),
    ] {
        for (css, w, h) in [
            ("width:50%;height:auto", 120., 60.),
            ("width:calc(50% - 20px);height:32px", 100., 32.),
            ("width:180px;max-width:50%;height:60px", 120., 60.),
            (
                "width:70px;min-width:calc(50% - 20px);height:40px",
                100.,
                40.,
            ),
            ("width:min(50%, 130px);height:max(30px, 40px)", 120., 40.),
            (
                "width:80px;height:auto;min-height:50px;max-height:60px",
                80.,
                50.,
            ),
        ] {
            for (model, extra) in [("content-box", 10.), ("border-box", 0.)] {
                let css = format!("{position}box-sizing:{model};padding:5px;{css}");
                let height = if model == "border-box" && css.ends_with("height:auto") {
                    h + 5.
                } else {
                    h + extra
                };
                failures.extend(mismatch(SVG, host, &css, (w + extra, height)));
            }
        }
    }
    assert!(failures.is_empty(), "{failures:#?}");
}

#[test]
fn svg_attribute_percentage() {
    check(
        "<svg width='50%' height='3em'></svg>",
        "",
        "font-size:10px",
        (120., 30.),
    );
}

#[test]
fn svg_ratio_only() {
    check(SVG, "", "", (240., 120.));
    check(SVG, "", "max-height:50px", (100., 50.));
    for host in [
        "display:flex;align-items:start",
        "display:grid;grid-template-columns:240px;grid-template-rows:160px",
    ] {
        check(SVG, host, "", (240., 120.));
        check(SVG, host, "max-height:50px", (100., 50.));
    }
}

#[test]
fn svg_beside_a_float_uses_the_block_width() {
    let html = "<style>body{margin:0}main{width:240px}aside{width:60px;height:80px;float:left}svg{width:50%;height:40px;background:green}</style><main><aside></aside><svg></svg></main>";
    let (b, _) = quads(html, 500., 200.)
        .into_iter()
        .find(|(_, c)| c.to_rgb() == gpui::rgb(0x008000))
        .expect("painted svg");
    assert_eq!((b.origin.x, b.size.width), (px(60.), px(120.)));
}

#[test]
fn svg_middle_aligns_centres_in_a_row() {
    let html = "<style>body{margin:0}main{width:240px}svg{width:25%;height:40px;vertical-align:middle;background:green}svg+svg{height:80px}</style><main><svg></svg><svg></svg></main>";
    let centres: Vec<_> = quads(html, 500., 200.)
        .into_iter()
        .filter(|(_, c)| c.to_rgb() == gpui::rgb(0x008000))
        .map(|(b, _)| f32::from(b.origin.y) + 0.5 * f32::from(b.size.height))
        .collect();
    assert_eq!(centres.len(), 2);
    assert_eq!(centres[0], centres[1]);
}

#[test]
fn svg_height_and_constraints_in_definite_space() {
    let mut failures = Vec::new();
    for host in [
        "display:flex;align-items:start",
        "display:grid;grid-template-rows:160px;grid-template-columns:240px",
    ] {
        for (css, w, h) in [
            ("height:50%;width:auto", 160., 80.),
            ("height:calc(50% - 20px);width:auto", 120., 60.),
            ("height:120px;max-height:50%;width:60px", 60., 80.),
            (
                "height:20px;min-height:calc(50% - 20px);width:60px",
                60.,
                60.,
            ),
            (
                "width:110px;height:auto;box-sizing:border-box;padding:10px 5px",
                110.,
                70.,
            ),
            (
                "width:110px;height:auto;box-sizing:border-box;padding:10px 5px;aspect-ratio:2",
                110.,
                55.,
            ),
            (
                "width:110px;height:auto;box-sizing:border-box;padding:10px 5px;aspect-ratio:auto 3",
                110.,
                70.,
            ),
        ] {
            failures.extend(mismatch(SVG, host, css, (w, h)));
        }
    }
    assert!(failures.is_empty(), "{failures:#?}");
}

#[test]
fn svg_natural_size_under_auto_and_containment() {
    let tag = "<svg width='80' height='40' viewBox='0 0 1 1'></svg>";
    check(tag, "", "width:auto;height:auto", (80., 40.));
    check(
        tag,
        "",
        "width:auto;height:auto;contain:size;contain-intrinsic-size:50px 20px",
        (50., 20.),
    );
    check(tag, "", "width:30px;height:min-content", (30., 15.));
}

#[test]
fn svg_percentage_in_a_track_or_remaining_flex_space() {
    for (layout, first) in [
        ("display:grid;grid-template-columns:80px 1fr", ""),
        ("display:flex", "flex:none;width:80px"),
    ] {
        let html = format!(
            "<!doctype html><style>body{{margin:0}}main{{width:360px;{layout}}}aside{{{first}}}section{{flex:1;min-width:0}}svg{{background:green;width:calc(50% - 10px)}}</style><main><aside></aside><section>{SVG}</section></main>"
        );
        let (bounds, _) = quads(&html, 600., 400.)
            .into_iter()
            .find(|(_, c)| c.to_rgb() == gpui::rgb(0x008000))
            .expect("painted svg");
        assert_eq!(bounds.size, size(px(130.), px(65.)), "{layout}");
    }
}
