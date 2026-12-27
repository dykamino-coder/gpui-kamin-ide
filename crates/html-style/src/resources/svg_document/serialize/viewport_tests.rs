//! Viewport sizing and user coordinates across all SVG instance boundaries.

use super::instance_tests::svg;
use crate::dom::parse_current;
use crate::values::DocumentValues;

pub(super) fn output(page: &str, size: (f32, f32)) -> String {
    let doc = DocumentValues::detached(Default::default());
    let nodes = parse_current(page, "", Default::default(), &doc);
    super::serialize_viewport(
        svg(&nodes).unwrap(),
        size,
        size.0,
        size.1,
        0.,
        0.,
        doc.values(),
    )
}

pub(super) fn first_pixel(markup: &str) -> Option<(usize, usize)> {
    let tree = resvg::usvg::Tree::from_str(markup, &Default::default()).ok()?;
    let mut pix = resvg::tiny_skia::Pixmap::new(200, 100).unwrap();
    resvg::render(&tree, Default::default(), &mut pix.as_mut());
    pix.data()
        .chunks_exact(4)
        .position(|p| p[3] != 0)
        .map(|i| (i % 200, i / 200))
}

#[test]
fn nested_width_uses_the_parent() {
    for attr in ["width='100%'", "", "width='auto'", "style='width:100%'"] {
        let page = format!(
            r##"<svg width="200" height="100"><defs><rect id="r" width="5" height="5" fill="red" style="translate:50% 0"/></defs><svg {attr} height="40"><use href="#r"/></svg></svg>"##
        );
        let out = output(&page, (200., 100.));
        assert_eq!(first_pixel(&out), Some((100, 0)), "{out}");
    }
}

#[test]
fn symbol_viewbox_defines_content_coordinates() {
    let page = r##"<svg width="200" height="100"><defs><symbol id="s" viewBox="0 0 200 100"><rect width="10" height="10" fill="red" style="translate:50% 0"/></symbol></defs><svg width="80" height="40"><use href="#s" width="80" height="40"/></svg></svg>"##;
    let out = output(page, (200., 100.));
    assert_eq!(first_pixel(&out), Some((40, 0)), "{out}");
}

#[test]
fn repeated_instances_fit_the_shared_parser_budget() {
    let mut refs = String::new();
    for i in 0..200 {
        for j in 0..2 {
            refs.push_str(&format!(r##"<use href="#a" color="rgb({i},{j},0)"/>"##));
        }
    }
    let page = format!(
        r#"<svg width="200" height="100"><defs><g id="a">{}<rect width="5" height="5" fill="red"/></g></defs><svg width="80" height="40">{refs}</svg></svg>"#,
        "<g/>".repeat(999)
    );
    let out = output(&page, (200., 100.));
    assert_eq!(first_pixel(&out), Some((0, 0)));
    assert_eq!(out.matches("<g ").count(), 1);
}

const PARENT: (f32, f32) = (200., 100.);
const BOX: (f32, f32) = (160., 80.);
const SHAPE: &str = r#"<rect width="8" height="8" style="translate:50% 50%"/>"#;

fn axis(index: usize, name: &str, base: f32) -> (String, Option<f32>) {
    match index {
        0 => (format!("{name}='{}px'", base * 0.4), Some(base * 0.4)),
        1 => (format!("{name}='50%'"), Some(base * 0.5)),
        2 => (format!("{name}='auto'"), None),
        _ => (String::new(), None),
    }
}

fn pair(i: usize) -> (String, Option<f32>, Option<f32>) {
    let (w, x) = axis(i % 4, "width", PARENT.0);
    let (h, y) = axis(i / 4, "height", PARENT.1);
    (format!("{w} {h}"), x, y)
}

#[test]
fn all_viewport_axes() {
    let mut failed = Vec::new();
    let mut total = 0;
    for kind in ["root", "nested", "g", "svg", "symbol"] {
        let linked = matches!(kind, "g" | "svg" | "symbol");
        for vb in [false, true] {
            let view = if vb {
                "viewBox='0 0 160 80' preserveAspectRatio='none'"
            } else {
                ""
            };
            for a in 0..if kind == "g" { 1 } else { 16 } {
                let (own, w, h) = pair(a);
                for b in 0..if linked { 16 } else { 1 } {
                    let (caller, u, v) = pair(b);
                    let size = if kind == "g" {
                        PARENT
                    } else if linked {
                        (u.or(w).unwrap_or(200.), v.or(h).unwrap_or(100.))
                    } else {
                        (w.unwrap_or(200.), h.unwrap_or(100.))
                    };
                    let content = if vb && kind != "g" { BOX } else { size };
                    let target = format!("<svg {own} {view}>{SHAPE}</svg>");
                    let page = match kind {
                        "root" => target,
                        "nested" => format!("<svg>{target}</svg>"),
                        _ => format!(
                            "<svg><defs><{kind} id='r' {own} {view}>{SHAPE}</{kind}></defs><use href='#r' {caller}/></svg>"
                        ),
                    };
                    let out = output(&page, if kind == "root" { size } else { PARENT });
                    let pos = first_pixel(&out);
                    let expected = Some(((size.0 / 2.) as usize, (size.1 / 2.) as usize));
                    let translate = format!("translate({} {})", content.0 / 2., content.1 / 2.);
                    total += 1;
                    if pos != expected || !out.contains(&translate) {
                        failed.push(format!("{kind} {vb} {a} {b} {pos:?} expected {expected:?} and {translate} in {out}"));
                    }
                }
            }
        }
    }
    assert_eq!(total, 1120);
    assert!(
        failed.is_empty(),
        "{} failures: {:#?}",
        failed.len(),
        &failed[..failed.len().min(4)]
    );
}

#[test]
fn a_symbol_can_be_used_at_two_independent_sizes() {
    let a = r##"<use href="#s" width="40%" height="40"/>"##;
    let b = r##"<use href="#s" width="1in" height="50%" y="50"/>"##;
    for refs in [format!("{a}{b}"), format!("{b}{a}")] {
        let page = format!(
            r#"<svg width="200" height="100"><defs><symbol id="s">{SHAPE}</symbol></defs>{refs}</svg>"#
        );
        let out = output(&page, PARENT);
        let tree = resvg::usvg::Tree::from_str(&out, &Default::default()).unwrap();
        let mut pix = resvg::tiny_skia::Pixmap::new(200, 100).unwrap();
        resvg::render(&tree, Default::default(), &mut pix.as_mut());
        for (x, y) in [(40, 20), (48, 75)] {
            assert_eq!(pix.data()[(200 * y + x) * 4 + 3], 255, "{out}");
        }
    }
}
