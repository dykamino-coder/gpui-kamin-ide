//! Canonicalization must preserve the original rasterizer's interpretation.

use super::*;
use resvg::{tiny_skia, usvg};

fn source(attributes: &str) -> String {
    format!(
        "<svg xmlns='http://www.w3.org/2000/svg' width='30' height='30' {attributes}><defs><filter id='f'><feFlood flood-color='blue'/></filter><linearGradient id='g'><stop stop-color='green'/></linearGradient></defs><g fill='red'><rect width='30' height='30' REFERENCE/></g></svg>"
    )
}

// Bypass both ImageStore and our SVG root fast paths: this is the oracle.
fn original_pixels(svg: &str) -> Vec<u8> {
    let tree = usvg::Tree::from_str(svg, &usvg::Options::default(), &usvg::Resolvers::default())
        .expect("usvg");
    let mut pixels = tiny_skia::Pixmap::new(30, 30).unwrap();
    resvg::render(
        &tree,
        tiny_skia::Transform::identity(),
        &mut pixels.as_mut(),
    );
    pixels.take()
}

fn cached_pixels(store: &mut ImageStore, svg: &str) -> Vec<u8> {
    let raster = store
        .rasterize_svg(svg, RasterRequest::new(30.0, 30.0, 1.0, 0.0))
        .expect("raster");
    let mut pixels = raster.bytes.to_vec();
    for p in pixels.chunks_exact_mut(4) {
        p.swap(0, 2);
        let alpha = u16::from(p[3]);
        for c in &mut p[..3] {
            *c = ((u16::from(*c) * alpha + 127) / 255) as u8;
        }
    }
    pixels
}

#[test]
fn unresolved_filter_string_keeps_original_pixels_in_every_cache_order() {
    let valid = source("").replace("REFERENCE", "filter='url(#f)'");
    let missing = source("").replace("REFERENCE", "filter='url(&quot;#f&#160;&quot;)'");
    let center = (15 * 30 + 15) * 4;
    assert_eq!(
        &original_pixels(&valid)[center..center + 4],
        &[0, 0, 255, 255]
    );
    assert_eq!(
        &original_pixels(&missing)[center..center + 4],
        &[255, 0, 0, 255]
    );
    for inputs in [
        vec![&valid, &missing],
        vec![&missing, &valid],
        vec![&missing],
    ] {
        let mut store = ImageStore::default();
        for svg in inputs {
            assert_eq!(
                cached_pixels(&mut store, svg),
                original_pixels(svg),
                "{svg}"
            );
        }
    }
}

#[test]
fn malformed_zero_viewbox_is_not_a_valid_zero_viewbox() {
    for (value, visible) in [
        ("0 0 0 30 1", true),
        ("0 0 0 30", false),
        ("0 0 30 30", true),
    ] {
        // No IDs: this must also work without canonicalization or a warm cache.
        let svg = format!(
            "<svg xmlns='http://www.w3.org/2000/svg' width='30' height='30' viewBox='{value}'><rect width='30' height='30' fill='red'/></svg>"
        );
        let original = original_pixels(&svg);
        assert_eq!(original[(15 * 30 + 15) * 4 + 3] != 0, visible, "{value}");
        assert_eq!(
            cached_pixels(&mut ImageStore::default(), &svg),
            original,
            "{value}"
        );
    }
}

#[test]
fn unproven_reference_properties_keep_exact_source_identity() {
    for reference in [
        "url(&quot;#f&#160;&quot;)",
        "url(#f&#160;)",
        "url(#absent)",
        "url(#f) blur(bad)",
        "url(#f) url(#absent)",
    ] {
        for attribute in [
            format!("filter='{reference}'"),
            format!("style='filter:{reference}'"),
        ] {
            let svg = source("").replace("REFERENCE", &attribute);
            assert_eq!(&*Identity::new(&svg).markup, svg, "{attribute}");
        }
    }
}

#[test]
fn canonicalization_preserves_rasterizer_results_for_malformed_attributes() {
    let mut cases = Vec::new();
    for reference in [
        "url(#f)",
        "url(&quot;#f&#160;&quot;)",
        "url(#f&#160;)",
        "url(#missing)",
        "url(#f) garbage",
        "url(#f",
        "URL(#f)",
        "url( #f )",
        "url(&quot;#f&quot;)",
        "blur(1) url(#f)",
        "url(#f) url(#missing)",
        "url(#f) blur(bad)",
    ] {
        for attribute in ["filter", "fill", "clip-path", "mask"] {
            cases.push(source("").replace("REFERENCE", &format!("{attribute}='{reference}'")));
            cases.push(source("").replace(
                "REFERENCE",
                &format!("style='{attribute}:{reference};opacity:1'"),
            ));
        }
    }
    for value in [
        "0 0 0 30 1",
        "0 0 -1 30",
        "0 0 0 30 junk",
        "0,0,0,30",
        "0 0 30 30 1",
        "0 0 NaN 30",
        "0 0 30",
        "0 0 30 30",
    ] {
        cases.push(source(&format!("viewBox='{value}'")).replace("REFERENCE", ""));
    }
    for svg in cases {
        let original = original_pixels(&svg);
        let identity = Identity::new(&svg);
        assert_eq!(
            original_pixels(&identity.markup),
            original,
            "canonical: {svg}"
        );
        assert_eq!(
            cached_pixels(&mut ImageStore::default(), &svg),
            original,
            "cache: {svg}"
        );
    }
}

fn no_link_properties_share_work(inline: bool) {
    for property in [
        "clip-path",
        "mask",
        "filter",
        "marker",
        "marker-start",
        "marker-mid",
        "marker-end",
        "fill",
        "stroke",
        "cursor",
        "color-profile",
    ] {
        let attribute = if inline {
            format!("style='{property}:none'")
        } else {
            format!("{property}='none'")
        };
        let inputs: Vec<_> = (0..8).map(|id| format!(
            "<svg xmlns='http://www.w3.org/2000/svg' width='30' height='30'><defs><linearGradient id='g{id}'><stop stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient></defs><g {attribute}><rect width='30' height='30' fill='url(#g{id})'/></g></svg>"
        )).collect();
        let originals: Vec<_> = inputs.iter().map(|svg| original_pixels(svg)).collect();
        let mut store = ImageStore::default();
        #[cfg(feature = "work-counters")]
        let session = crate::work::Session::begin();
        for (svg, original) in inputs.iter().zip(originals) {
            assert_eq!(cached_pixels(&mut store, svg), original, "{attribute}");
        }
        #[cfg(feature = "work-counters")]
        {
            use crate::work::Counter;
            let counts = session.finish();
            let total = |c: Counter| counts.0.iter().map(|p| p[c as usize]).sum::<u64>();
            assert_eq!(total(Counter::SvgRenderCalls), 1, "{attribute}");
            assert_eq!(total(Counter::SvgParseCalls), 1, "{attribute}");
            assert_eq!(total(Counter::SvgRasterCacheMisses), 1, "{attribute}");
            assert_eq!(total(Counter::SvgRasterCacheHits), 7, "{attribute}");
        }
        assert_eq!(store.rasters.cache.len(), 1, "{attribute}");
    }
}

#[test]
fn no_link_presentation_properties_share_renamed_gradient_rasters() {
    no_link_properties_share_work(false);
}

#[test]
fn no_link_inline_properties_share_renamed_gradient_rasters() {
    no_link_properties_share_work(true);
}
