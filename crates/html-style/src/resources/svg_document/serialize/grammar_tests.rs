//! SVG list, length and parser admission matrix for the serializer.

use super::super::instance_tests::svg;
use super::super::viewport_tests::{first_pixel, output};
use crate::dom::{Node, parse_current};
use crate::values::DocumentValues;

const SIZE: (f32, f32) = (200., 100.);

fn repeated(body: &str, count: usize) -> String {
    let refs: String = (20..20 + count)
        .map(|w| format!("<use href='#s' width='{w}' height='40'/>"))
        .collect();
    output(
        &format!(
            "<svg width='200' height='100'><defs><symbol id='s'>{body}</symbol></defs>{refs}</svg>"
        ),
        SIZE,
    )
}

#[test]
fn grammar_and_limits() {
    let mut failed = Vec::new();
    let mut check = |name: String, ok: bool| {
        if !ok {
            failed.push(name)
        }
    };
    for sep in [
        " ", "\t", "\n", "\r", "\r\n", ",", ", ", " ,", "\t,\n", "  \t  ",
    ] {
        let page = format!(
            r##"<svg width="200" height="100"><defs><symbol id="s" viewBox="0 0{sep}200 100"><rect width="10" height="10" fill="red" style="translate:50% 0"/></symbol></defs><svg width="80" height="40"><use href="#s" width="80" height="40"/></svg></svg>"##
        );
        check(
            format!("viewBox {sep:?}"),
            first_pixel(&output(&page, SIZE)) == Some((40, 0)),
        );
        let page = format!(
            "<svg><polygon points='0{sep}0 10{sep}0 10{sep}10 0{sep}10' transform='translate(4{sep}6)'/></svg>"
        );
        check(
            format!("points/transform {sep:?}"),
            first_pixel(&output(&page, SIZE)) == Some((4, 6)),
        );
    }
    let mut lengths = vec![
        ("80", 80.),
        ("80px", 80.),
        ("40%", 80.),
        ("5em", 80.),
        ("5rem", 80.),
        ("1in", 96.),
        ("2.54cm", 96.),
        ("25.4mm", 96.),
        ("72pt", 96.),
        ("6pc", 96.),
        ("101.6Q", 96.),
        ("8e1", 80.),
        ("8E1PX", 80.),
        ("calc(50% - 1em - 4px)", 80.),
        ("max(40%,20px)", 80.),
        ("1lh", 19.2),
        ("1rlh", 19.2),
        ("calc(50% - 20px)", 80.),
        ("min(50%,80px)", 80.),
        ("clamp(1px,40%,90px)", 80.),
    ];
    let doc = DocumentValues::detached(Default::default());
    let vcx = doc.values();
    let (ch, ex) = crate::style::font_metrics::horizontal("", 16., vcx);
    let cap = crate::style::font_metrics::vertical("", 16., vcx).2;
    let ic = crate::style::font_metrics::ideographic("", 16., vcx);
    lengths.extend([
        ("1ch", ch),
        ("1ex", ex),
        ("1cap", cap),
        ("1ic", ic),
        ("1rch", 8.),
        ("1rex", 8.),
        ("1rcap", 11.2),
        ("1ric", 16.),
    ]);
    let mut rows: Vec<_> = lengths
        .into_iter()
        .map(|(v, n)| (v.to_owned(), n))
        .collect();
    for prefix in ["v", "sv", "lv", "dv", "cq"] {
        for (unit, k) in [
            ("w", 2.),
            ("h", 1.),
            ("i", 2.),
            ("b", 1.),
            ("min", 1.),
            ("max", 2.),
        ] {
            rows.push((format!("40{prefix}{unit}"), 40. * k));
        }
    }
    for (text, expected) in rows {
        for tag in ["use", "svg", "image", "pattern"] {
            let page = format!(
                "<svg><{tag} width='{text}' height='{text}' patternUnits='userSpaceOnUse'/></svg>"
            );
            let doc = DocumentValues::detached(Default::default());
            let nodes = parse_current(&page, "", Default::default(), &doc);
            let root = svg(&nodes).unwrap();
            let el = root
                .children
                .iter()
                .find_map(|n| match n {
                    Node::Element(e) => Some(e),
                    _ => None,
                })
                .unwrap();
            for axis in ["width", "height"] {
                let actual = super::axis(
                    el,
                    super::SerializeCx::root(el, doc.values()),
                    axis,
                    200.,
                    doc.values().with_viewport(SIZE),
                );
                check(
                    format!("{tag} {axis} {text}: {actual:?}"),
                    actual.is_some_and(|v| (v - expected).abs() < 0.01),
                );
            }
        }
    }
    let calc = r##"<svg width="200" height="100"><defs><symbol id="s"><rect width="5" height="5" style="translate:50% 0"/></symbol></defs><use href="#s" width="calc(50% - 20px)" height="40"/></svg>"##;
    check(
        "calc use pixels".into(),
        first_pixel(&output(calc, SIZE)) == Some((40, 0)),
    );
    let clips = repeated(
        &r#"<rect width="5" height="5" fill="red" clip-path="inset(1px)"/>"#.repeat(1000),
        150,
    );
    check(
        "XML + typed + expanded clip nodes".into(),
        clips.matches("<clipPath ").count() <= 1000 && first_pixel(&clips).is_some(),
    );
    drop(clips);
    let note = "a".repeat(65536);
    let bytes = repeated(
        &format!(
            r#"<rect width="5" height="5" fill="red" style="translate:1px 0" data-note="{note}"/>"#
        ),
        1024,
    );
    check(
        "64 MiB source bytes".into(),
        bytes.len() <= 64 * 1024 * 1024 && first_pixel(&bytes) == Some((1, 0)),
    );
    use super::super::limits::{SOURCE_BYTE_LIMIT, fits};
    for (nodes, depth, ok) in [
        (1_000_000, 1022, true),
        (1_000_001, 0, false),
        (1, 1023, false),
    ] {
        check(
            format!("nodes {nodes} depth {depth}"),
            fits(nodes, depth) == ok,
        );
    }
    assert_eq!(SOURCE_BYTE_LIMIT, 64 * 1024 * 1024);
    let page = calc.replace("translate:50%", "translate:10%");
    let calc = page.as_str();
    check(
        "specialized pixels".into(),
        first_pixel(&bounded(calc, usize::MAX)) == Some((8, 0)),
    );
    let size = bounded(calc, usize::MAX).len();
    check(
        "last admissible byte".into(),
        bounded(calc, size).len() == size,
    );
    let fallback = bounded(calc, size - 1);
    check(
        "one byte over".into(),
        fallback.contains("href=\"#s\"") && first_pixel(&fallback) == Some((20, 0)),
    );
    assert!(failed.is_empty(), "{failed:?}");
}

fn bounded(page: &str, limit: usize) -> String {
    use super::super::{Instances, SerializeCx, write_with};
    use crate::resources::svg_document::ClipIds;
    let doc = DocumentValues::detached(Default::default());
    let nodes = parse_current(page, "", Default::default(), &doc);
    let root = svg(&nodes).unwrap();
    let ids = ClipIds::for_document(root);
    let mut graph = Instances::new(root, SIZE, doc.values());
    let mut cx = SerializeCx::root(root, doc.values());
    cx.view_box = SIZE;
    let mut out =
        String::from(r#"<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">"#);
    for child in &root.children {
        if let Node::Element(e) = child {
            write_with(e, &mut out, &ids, cx, &mut graph, doc.values());
        }
    }
    graph.finish_with_limit(&mut out, &ids, doc.values(), limit);
    out.push_str("</svg>");
    assert_eq!(
        doc.take_diagnostics().0.len(),
        usize::from(out.len() < limit && limit != usize::MAX)
    );
    out
}
