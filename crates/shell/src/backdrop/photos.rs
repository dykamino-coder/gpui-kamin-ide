//! The photos that come with the program, and the person's own.

use image::RgbaImage;
use std::path::Path;
use std::sync::{Arc, Mutex};

macro_rules! photo {
    ($name:literal) => {
        (
            $name,
            include_bytes!(concat!("../../assets/photos/", $name, ".webp")).as_slice(),
        )
    };
}

/// Name and file, in the order of the Style window. Where they come from:
/// `assets/photos/SOURCES.md`.
pub(crate) const BUILT_IN: &[(&str, &[u8])] = &[
    photo!("lake"),
    photo!("ridge"),
    photo!("peak"),
    photo!("city"),
    photo!("dune"),
    photo!("haze"),
    photo!("wave"),
    photo!("bay"),
    photo!("fog"),
    photo!("meadow"),
    photo!("lilac"),
    photo!("dusk"),
    photo!("ember"),
    photo!("frost"),
];

/// A larger photo is scaled down at once: only its blurred colours are used.
const LONGEST: u32 = 1920;

pub(crate) fn open(photo: &str) -> Option<RgbaImage> {
    let built_in = BUILT_IN.iter().find(|(name, _)| *name == photo);
    let picture = match built_in {
        Some((_, bytes)) => image::load_from_memory(bytes).ok()?,
        None => image::ImageReader::open(Path::new(photo))
            .ok()?
            .with_guessed_format()
            .ok()?
            .decode()
            .ok()?,
    };
    if picture.width().max(picture.height()) > LONGEST {
        return Some(picture.thumbnail(LONGEST, LONGEST).to_rgba8());
    }
    Some(picture.to_rgba8())
}

/// Path, version and longer side of a photo, and the photo that small.
type Held = (String, u64, u32, Arc<RgbaImage>);

/// The photo a slider is being moved for: it is not read for every step.
static HELD: Mutex<Option<Held>> = Mutex::new(None);

/// `photo` with a longer side of `longest` pixels. `hold`: it will be asked for
/// again in a moment.
pub(super) fn small(photo: &str, longest: u32, hold: bool) -> Option<Arc<RgbaImage>> {
    let version = version(photo);
    let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
    let known = held
        .take_if(|(of, v, side, _)| of == photo && *v == version && *side == longest)
        .map(|(.., small)| small);
    let small = match known {
        Some(small) => small,
        None => {
            let full = open(photo)?;
            let (w, h) = full.dimensions();
            let scale = (longest as f32 / w.max(h) as f32).min(1.0);
            let side = |v: u32| ((v as f32 * scale).round() as u32).max(1);
            Arc::new(image::imageops::thumbnail(&full, side(w), side(h)))
        }
    };
    *held = hold.then(|| (photo.into(), version, longest, small.clone()));
    Some(small)
}

/// Changes with the contents behind the name of the photo.
pub(super) fn version(photo: &str) -> u64 {
    if BUILT_IN.iter().any(|(name, _)| *name == photo) {
        return 0;
    }
    std::fs::metadata(photo)
        .and_then(|file| file.modified())
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |at| at.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_built_in_photo_opens() {
        for (name, _) in BUILT_IN {
            let photo = open(name).unwrap_or_else(|| panic!("{name}"));
            assert_eq!(photo.dimensions(), (1920, 1200), "{name}");
        }
    }

    #[test]
    fn a_missing_file_is_no_photo() {
        assert!(open("C:/no such folder/photo.jpg").is_none());
        assert_eq!(version("C:/no such folder/photo.jpg"), 0);
    }
}
