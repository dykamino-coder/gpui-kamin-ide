//! The pictures that the signs on the screen share. Each is drawn when its turn
//! comes, once for all signs; with the last sign all of them go.

use super::net::{Ball, STEPS};
use gpui::{App, RenderImage, Rgba};
use std::sync::{Arc, Mutex};

#[derive(Clone, Copy, PartialEq)]
struct Of {
    large: bool,
    side: usize,
    ink: [u8; 3],
}

#[derive(Default)]
struct Kept {
    signs: usize,
    pictures: Vec<(Of, u64, Arc<RenderImage>)>,
}

static KEPT: Mutex<Kept> = Mutex::new(Kept {
    signs: 0,
    pictures: Vec::new(),
});

fn kept() -> std::sync::MutexGuard<'static, Kept> {
    KEPT.lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) fn sign_comes() {
    kept().signs += 1;
}

pub(super) fn sign_goes(cx: &mut App) {
    let mut kept = kept();
    kept.signs -= 1;
    if kept.signs > 0 {
        return;
    }
    let pictures = std::mem::take(&mut kept.pictures);
    drop(kept);
    for (_, _, picture) in pictures {
        cx.drop_image(picture, None);
    }
}

pub(super) fn picture(ball: &Ball, side: usize, ink: Rgba, step: u64) -> Arc<RenderImage> {
    let ink = [ink.b, ink.g, ink.r].map(|part| (part * 255.0).round() as u8);
    let of = Of {
        large: ball.is_large(),
        side,
        ink,
    };
    let mut kept = kept();
    let same = |(a, at, _): &&(Of, u64, Arc<RenderImage>)| *a == of && *at == step;
    if let Some((_, _, picture)) = kept.pictures.iter().find(same) {
        return picture.clone();
    }
    // BGRA. The renderer multiplies by what is covered: done here as well, the thin
    // lines would be fainter than those of the pages.
    let [b, g, r] = ink;
    let covered = ball.picture(side, step % STEPS);
    let points = covered.iter().flat_map(|&covered| [b, g, r, covered]);
    let (side_px, points) = (side as u32, points.collect());
    let pixels = image::RgbaImage::from_raw(side_px, side_px, points).expect("a full square");
    let picture = Arc::new(RenderImage::new([image::Frame::new(pixels)]));
    kept.pictures.push((of, step, picture.clone()));
    picture
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::orb::net::SMALL;

    #[test]
    fn a_thin_line_keeps_the_whole_colour_of_the_sign() {
        let ink = gpui::rgb(0x336699);
        let picture = picture(&SMALL, 24, ink, 0);
        let points = picture.as_bytes(0).expect("one frame");
        assert!(points.chunks(4).any(|p| (1..128).contains(&p[3])));
        assert!(points.chunks(4).all(|p| p[..3] == [0x99, 0x66, 0x33]));
    }
}
