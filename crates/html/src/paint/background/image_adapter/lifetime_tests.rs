//! Intrinsic dimensions and repeated uploads do not require resident decoded pixels.

use super::*;
use crate::resources::images::{cache::DecodedImageCache, fixtures, types::*};

#[test]
fn image_lifetime_intrinsic_size_and_upload_survive_released_pixels() {
    let cache = DecodedImageCache::new(0);
    let budget =
        crate::budget::DocumentBudget::new(Default::default(), Default::default()).unwrap();
    let (decoded, _) = cache.decode(
        fixtures::png(3, 2).into(),
        DecodeOptions {
            colour: ColourPolicy::CssBgra,
            ..Default::default()
        },
        &budget,
    );
    let (DecodedImage::Raster(raster), metadata) = decoded.unwrap() else {
        panic!("raster")
    };
    let RasterImage::Encoded(encoded) = &raster else {
        panic!("file backing")
    };
    let pixels = encoded.pixels_once().unwrap();
    let weak = Arc::downgrade(&pixels);
    let expected = pixels.bytes.to_vec();
    let image = upload_image(&raster).unwrap();
    drop(pixels);
    assert!(
        weak.upgrade().is_none(),
        "upload must not retain CPU pixels"
    );
    for _ in 0..3 {
        assert_eq!(raster.size(), (3, 2));
        assert_eq!(metadata.natural.w, Some(3.));
        assert_eq!(metadata.natural.h, Some(2.));
        assert_eq!(image.size(0), gpui::size(3.into(), 2.into()));
        assert!(image.as_bytes(0).is_none());
        assert_eq!(image.upload_bytes(0).unwrap().as_ref(), expected);
    }
}
