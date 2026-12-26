//! Serialization isolates document state and restores the surrounding viewport.

use super::{serialize, serialize_sized, write_element};
use crate::dom::{Element, Node, parse};
use crate::style::values::value::Len;
use crate::values::DocumentValues;

fn find(nodes: &[Node], tag: &str) -> Option<Element> {
    nodes.iter().find_map(|node| match node {
        Node::Element(e) if e.tag == tag => Some(e.clone()),
        Node::Element(e) => find(&e.children, tag),
        Node::Text(_) => None,
    })
}

fn translate_rects(e: &mut Element) {
    if e.tag == "rect" {
        e.style.used_mut().reset_transforms.transform = Some(Default::default());
        e.style.used_mut().reset_transforms.translate = Some((Len::Pct(0.5), Len::Pct(0.5)));
    }
    for child in &mut e.children {
        if let Node::Element(child) = child {
            translate_rects(child);
        }
    }
}

#[test]
fn sized_document_does_not_change_independent_serialization() {
    let doc = DocumentValues::detached(Default::default());
    let large = find(&parse(r#"<svg width="800" height="600"/>"#, ""), "svg").expect("svg");
    let mut rect = find(&parse("<svg><rect/></svg>", ""), "rect").expect("rect");
    translate_rects(&mut rect);
    let mut before = String::new();
    write_element(&rect, &mut before, doc.values());
    serialize_sized(&large, 800.0, 600.0, 0.0, 0.0, doc.values());
    let mut after = String::new();
    write_element(&rect, &mut after, doc.values());
    assert_eq!(after, before);
    assert!(after.contains("translate(150 75)"), "{after}");
}

#[test]
fn nested_viewport_does_not_change_following_sibling() {
    let doc = DocumentValues::detached(Default::default());
    let mut root = find(
        &parse(r#"<svg width="200" height="100"><rect/><svg width="80" height="40"><rect/></svg><rect/></svg>"#, ""),
        "svg",
    ).expect("svg");
    translate_rects(&mut root);
    let out = serialize(&root, doc.values());
    assert_eq!(out.matches("translate(100 50)").count(), 2, "{out}");
    assert_eq!(out.matches("translate(40 20)").count(), 1, "{out}");
}

#[test]
fn used_viewport_preserves_the_natural_size_and_expands_viewbox_from_css_size() {
    let doc = DocumentValues::detached(Default::default());
    let root = find(
        &parse(
            r#"<svg width="162" height="81" viewBox="0 0 162 81"><rect/></svg>"#,
            "",
        ),
        "svg",
    )
    .expect("svg");
    let natural = crate::dom::resource_facts::SvgFacts::of(&root);
    let out = super::serialize_viewport(&root, (90.0, 45.0), 100.0, 50.0, 0.0, 0.0, doc.values());
    assert!(out.contains(r#"viewBox="0 0 180 90""#), "{out}");
    assert_eq!(crate::dom::resource_facts::SvgFacts::of(&root), natural);
}

#[test]
fn used_viewport_supplies_the_child_percentage_reference_without_a_viewbox() {
    let doc = DocumentValues::detached(Default::default());
    let mut root = find(
        &parse(r#"<svg width="162" height="81"><rect/></svg>"#, ""),
        "svg",
    )
    .expect("svg");
    translate_rects(&mut root);
    let out = super::serialize_viewport(&root, (90.0, 45.0), 90.0, 45.0, 0.0, 0.0, doc.values());
    assert!(out.contains("translate(45 22.5)"), "{out}");
    let facts = crate::dom::resource_facts::SvgFacts::of(&root);
    assert_eq!(facts.width.zip(facts.height), Some((162., 81.)));
}

#[test]
fn serialized_presentation_shares_raster_work_across_local_resource_names() {
    serialized_presentation(false);
}

#[test]
fn serialized_gradients_share_work_and_keep_paint_edges() {
    serialized_presentation(true);
}

fn serialized_presentation(gradient: bool) {
    use crate::resources::images::{store::ImageStore, svg_raster::RasterRequest};
    use std::sync::Arc;

    let doc = DocumentValues::detached(Default::default());
    let markup: Vec<_> = (0..8)
        .map(|i| {
            let defs = if gradient {
                format!("<linearGradient id='g{i}'><stop stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient><linearGradient id='h{i}'><stop stop-color='yellow'/></linearGradient>")
            } else { String::new() };
            let fill = if gradient { format!("url(#g{i})") } else { "#397".into() };
            let root = find(
                &parse(
                    &format!(
                        "<svg xmlns='http://www.w3.org/2000/svg' width='12' height='8' overflow='visible'><defs>{defs}<filter id='f{i}'><feTurbulence baseFrequency='.05' numOctaves='3'/><feDisplacementMap in='SourceGraphic' scale='3'/></filter></defs><rect width='20' height='20' fill='{fill}' filter='url(#f{i})'/></svg>"
                    ),
                    "",
                ),
                "svg",
            )
            .expect("svg");
            serialize(&root, doc.values())
        })
        .collect();
    assert!(markup[0].contains("style="), "{}", markup[0]);
    let store = ImageStore::default();
    #[cfg(feature = "work-counters")]
    let session = crate::work::Session::begin();
    let rasters: Vec<_> = [0.0, 1.0]
        .into_iter()
        .map(|padding| {
            let req = RasterRequest::new(12.0, 8.0, 1.0, padding);
            markup
                .iter()
                .map(|svg| {
                    store
                        .rasterize_svg(svg, req)
                        .unwrap_or_else(|| panic!("raster: {svg}"))
                })
                .collect::<Vec<_>>()
        })
        .collect();
    #[cfg(feature = "work-counters")]
    {
        use crate::work::Counter;
        let counts = session.finish();
        let total = |c: Counter| counts.0.iter().map(|p| p[c as usize]).sum::<u64>();
        assert_eq!(total(Counter::SvgRenderCalls), 2);
        assert_eq!(total(Counter::SvgParseCalls), 2);
        assert_eq!(total(Counter::SvgRasterCacheMisses), 2);
        assert_eq!(total(Counter::SvgRasterCacheHits), 14);
    }
    for (padding, group) in [0.0, 1.0].into_iter().zip(&rasters) {
        for raster in &group[1..] {
            assert!(Arc::ptr_eq(&group[0], raster));
        }
        let req = RasterRequest::new(12.0, 8.0, 1.0, padding);
        let fresh = ImageStore::default()
            .rasterize_svg(&markup[7], req)
            .expect("fresh raster");
        assert_eq!(group[0].bytes, fresh.bytes);
        let changes = if gradient {
            vec![
                markup[7].replace("url(#g7)", "url(#h7)"),
                markup[7].replace("stop-color=\"red\"", "stop-color=\"lime\""),
            ]
        } else {
            vec![markup[7].replace("fill:#397", "fill:red")]
        };
        for changed in changes {
            assert_ne!(changed, markup[7]);
            let cached = store.rasterize_svg(&changed, req).expect("changed raster");
            let fresh = ImageStore::default()
                .rasterize_svg(&changed, req)
                .expect("fresh changed raster");
            assert!(!Arc::ptr_eq(&group[0], &cached));
            assert_ne!(group[0].bytes, cached.bytes);
            assert_eq!(cached.bytes, fresh.bytes);
        }
    }
}
