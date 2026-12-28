//! Small copies of the photos for the Style window.

use super::kept::picture;
use super::photos::BUILT_IN;
use gpui::RenderImage;
use image::RgbaImage;
use std::sync::{Arc, LazyLock};

const SIZE: (u32, u32) = (150, 100);

macro_rules! small {
    ($($name:literal),*) => {
        [$(($name, include_bytes!(concat!("../../assets/photos/small/", $name, ".webp")).as_slice())),*]
    };
}

const FILES: [(&str, &[u8]); BUILT_IN.len()] = small![
    "lake", "ridge", "peak", "city", "dune", "haze", "wave", "bay", "fog", "meadow", "lilac",
    "dusk", "ember", "frost"
];

static MADE: LazyLock<Vec<(&str, Arc<RenderImage>)>> = LazyLock::new(|| {
    (FILES.iter())
        .filter_map(|(name, file)| {
            let photo = image::load_from_memory(file).ok()?.to_rgba8();
            Some((*name, as_picture(photo)))
        })
        .collect()
});

/// The atlas wants BGRA.
fn as_picture(mut photo: RgbaImage) -> Arc<RenderImage> {
    for pixel in photo.pixels_mut() {
        pixel.0.swap(0, 2);
    }
    picture(photo)
}

/// Names and copies of the photos of the program.
pub(crate) fn built_in() -> &'static [(&'static str, Arc<RenderImage>)] {
    &MADE
}

/// The middle of any photo, as small.
pub(crate) fn of(photo: &RgbaImage) -> Arc<RenderImage> {
    let (w, h) = photo.dimensions();
    // Whole columns or whole rows, whichever is short.
    let (cut_w, cut_h) = if w * SIZE.1 > h * SIZE.0 {
        ((h * SIZE.0 / SIZE.1).max(1), h)
    } else {
        (w, (w * SIZE.1 / SIZE.0).max(1))
    };
    let middle =
        image::imageops::crop_imm(photo, (w - cut_w) / 2, (h - cut_h) / 2, cut_w, cut_h).to_image();
    as_picture(image::imageops::thumbnail(&middle, SIZE.0, SIZE.1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_photo_has_its_small_copy() {
        let names: Vec<_> = built_in().iter().map(|(name, _)| *name).collect();
        let photos: Vec<_> = BUILT_IN.iter().map(|(name, _)| *name).collect();
        assert_eq!(names, photos);
    }

    #[test]
    fn a_small_copy_has_one_size_whatever_the_photo() {
        for (w, h) in [(4000, 300), (300, 4000), (60, 40), (1, 1)] {
            let small = of(&RgbaImage::new(w, h));
            let size = small.size(0);
            assert_eq!((size.width.0, size.height.0), (150, 100), "{w}x{h}");
        }
    }
}
