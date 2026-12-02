//! Review regressions exercise decoded image sources and serialized gradients.

use super::*;
use crate::resources::images::{
    fixtures::data_url,
    store::{ImageRequest, ImageState},
    types::DecodedImage,
};

fn image(store: &mut ImageStore, id: &str, zero: bool) -> Arc<CpuRaster> {
    let width = if zero { 0 } else { 30 };
    let svg = format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" data-note="viewBox=Z 0 0 " id="{id}" viewBox="0 0 {width} 30"><rect width="30" height="30" style="fill:red"/></svg>"#
    );
    let (url, _) = store.resolve(&data_url("image/svg+xml", svg.as_bytes()));
    let id = store.request(ImageRequest {
        url,
        options: Default::default(),
    });
    store.complete_pending();
    let view = store.snapshot();
    let Some(ImageState::Ready {
        image: DecodedImage::Vector(vector),
        ..
    }) = view.state(id)
    else {
        panic!("decoded vector")
    };
    assert_eq!(
        (vector.natural.w, vector.natural.h),
        (Some(30.0), Some(30.0))
    );
    store
        .rasterize_svg(&vector.markup, RasterRequest::new(30.0, 30.0, 1.0, 0.0))
        .expect("raster")
}

#[test]
fn decoded_images_read_actual_root_attributes_in_every_cache_order() {
    for ids in [vec!["Q"], vec!["Z"], vec!["Q", "Z"], vec!["Z", "Q"]] {
        let mut store = ImageStore::default();
        for id in ids {
            let raster = image(&mut store, id, false);
            assert_eq!(raster.pixel(15, 15), Some([0, 0, 255, 255]), "{id}");
        }
        let raster = image(&mut store, "zero", true);
        assert_eq!(raster.pixel(15, 15), Some([0, 0, 0, 0]));
    }
}

#[test]
fn canonical_document_matches_the_original_uncached_pixel_producer() {
    for style in [
        "fill:url(#g);opacity:.5;stroke-linecap:round",
        "fill:url(&quot;#g&quot;) red;stroke:blue;stroke-width:2",
        "fill:red;fill:url(#g)!important;fill:blue",
        "fill:currentColor;stroke:red;stroke-dasharray:2 1",
    ] {
        let svg = format!(
            "<svg xmlns='http://www.w3.org/2000/svg' width='12' height='8' color='green'><defs><linearGradient id='g'><stop stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient></defs><rect width='12' height='8' style='{style}'/></svg>"
        );
        for density in [1.0, 2.0] {
            let req = RasterRequest::new(12.0, 8.0, density, 0.0);
            let original =
                svg_raster::rasterize(&svg, req, Arc::new(Database::new()), &|_| None, true)
                    .expect("original");
            let canonical = ImageStore::default()
                .rasterize_svg(&svg, req)
                .expect("canonical");
            assert_eq!(original.bytes, canonical.bytes, "{style}");
        }
    }
}

#[test]
fn root_dimensions_ignore_metadata_and_accept_xml_attribute_syntax() {
    use crate::resources::images::vector::{degenerate_viewbox, svg_size};
    let svg = r#"<!-- <svg viewBox='0 0 0 0'> --><svg xmlns="http://www.w3.org/2000/svg" data-note="width='90' height='10' viewBox='0 0 0 0' >" width = '30' height = '20' viewBox = '0 0 60 40'/>"#;
    let size = svg_size(svg);
    assert_eq!(
        (size.w, size.h, size.ratio),
        (Some(30.0), Some(20.0), Some(1.5))
    );
    assert!(!degenerate_viewbox(svg));
    assert!(degenerate_viewbox(&svg.replace("0 0 60 40", "0 0 0 40")));
}
