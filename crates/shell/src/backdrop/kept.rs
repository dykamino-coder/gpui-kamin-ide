//! The prepared picture on disk, one for each brightness: the next start and a
//! change between dark and light prepare nothing.
//!
//! The file is a line of JSON with what it was made of and its size, then rows
//! of BGRA.

use super::look::Kind;
use super::{Look, photos};
use gpui::RenderImage;
use image::RgbaImage;
use std::path::PathBuf;
use std::sync::Arc;

fn path(dark: bool) -> PathBuf {
    let (_, cache) = crate::host_link::data_dirs();
    cache.join(if dark {
        "backdrop-dark.bgra"
    } else {
        "backdrop-light.bgra"
    })
}

/// Everything the pixels depend on. The number is of the way of preparing.
fn source(look: &Look, longest: u32) -> serde_json::Value {
    if look.kind != Kind::Photo {
        let colours = look.colours();
        return serde_json::json!([3, look.kind, colours, look.reach, look.depth, longest]);
    }
    let version = photos::version(&look.photo);
    serde_json::json!([3, look.photo, version, look.blur, look.depth, longest])
}

pub(super) fn picture(pixels: RgbaImage) -> Arc<RenderImage> {
    Arc::new(RenderImage::new([image::Frame::new(pixels)]))
}

pub(super) fn read(look: &Look, dark: bool) -> Option<Arc<RenderImage>> {
    let file = std::fs::read(path(dark)).ok()?;
    unpack(&file, &source(look, look.recipe(dark).longest)).map(picture)
}

pub(super) fn pixels(look: &Look, dark: bool) -> Option<RgbaImage> {
    let file = std::fs::read(path(dark)).ok()?;
    notice_pixels(&file, look, dark)
}

fn notice_pixels(file: &[u8], look: &Look, dark: bool) -> Option<RgbaImage> {
    // The notice can stretch either cached resolution. Probing the GPU
    // here competes with the window creating its DirectX device.
    [false, true]
        .into_iter()
        .find_map(|software| unpack(file, &source(look, look.recipe_for(dark, software).longest)))
}

pub(super) fn write(look: &Look, dark: bool, pixels: &RgbaImage) {
    let path = path(dark);
    let file = pack(&source(look, look.recipe(dark).longest), pixels);
    if let Err(error) = crate::atomic_file::replace(&path, &file) {
        eprintln!("[backdrop] {}: {error}", path.display());
    }
}

fn pack(source: &serde_json::Value, pixels: &RgbaImage) -> Vec<u8> {
    let (w, h) = pixels.dimensions();
    let mut file = serde_json::json!([source, w, h]).to_string().into_bytes();
    file.push(b'\n');
    file.extend_from_slice(pixels.as_raw());
    file
}

fn unpack(file: &[u8], source: &serde_json::Value) -> Option<RgbaImage> {
    let end = file.iter().position(|&byte| byte == b'\n')?;
    let (of, w, h): (serde_json::Value, u32, u32) = serde_json::from_slice(&file[..end]).ok()?;
    if of != *source {
        return None;
    }
    let pixels = &file[end + 1..];
    (pixels.len() == w as usize * h as usize * 4)
        .then(|| RgbaImage::from_raw(w, h, pixels.to_vec()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn notice_accepts_either_resolution_only_for_the_current_picture() {
        let look = Look::default();
        let pixels = RgbaImage::new(3, 2);
        for software in [false, true] {
            let key = source(&look, look.recipe_for(true, software).longest);
            let file = pack(&key, &pixels);
            assert_eq!(notice_pixels(&file, &look, true).as_ref(), Some(&pixels));
            let mut changed = look.clone();
            changed.blur += 1.0;
            assert!(notice_pixels(&file, &changed, true).is_none());
        }
    }

    #[test]
    fn a_kept_picture_comes_back_only_for_what_it_was_made_of() {
        let pixels = RgbaImage::from_fn(5, 3, |x, y| image::Rgba([x as u8, y as u8, 10, 255]));
        let made_of = serde_json::json!([1, "lake", 44.5]);
        let file = pack(&made_of, &pixels);
        assert_eq!(unpack(&file, &made_of), Some(pixels));
        assert_eq!(unpack(&file, &serde_json::json!([1, "lake", 45.0])), None);
        assert_eq!(unpack(&file[..file.len() - 1], &made_of), None);
        assert_eq!(unpack(b"", &made_of), None);
    }
}
