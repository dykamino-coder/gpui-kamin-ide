//! What the waiting window shows, without its words: the ground of the program,
//! a card in the middle and the cross of the title bar. Pixels are BGRA.

use image::RgbaImage;
use kamin_theme::{Color, Palette, ThemeKind};

/// Size of the card and its corner, in units of 1/96 inch.
pub(super) const CARD: (f32, f32) = (400.0, 92.0);
const CORNER: f32 = 14.0;
/// The middle of the cross, from the right and the upper edge.
pub(super) const CROSS: (f32, f32) = (17.0, 25.0);

/// How the program looked when it was left.
pub(super) struct Wear {
    pub(super) palette: Palette,
    // Keep the resize in the optimized image library even in a debug shell.
    ground: Option<(image::DynamicImage, f32)>,
}

impl Wear {
    pub(super) fn kept(layout: &serde_json::Value) -> Self {
        let (dark, palette) = match crate::theme_sync::theme_on_disk(layout) {
            Some((dark, theme)) => (dark, crate::theme_sync::palette_of(&theme, dark)),
            None => {
                let light = layout.get("themeChoice").and_then(|it| it.as_str()) == Some("light");
                let kind = if light {
                    ThemeKind::Light
                } else {
                    ThemeKind::Dark
                };
                (!light, *kind.palette_base())
            }
        };
        Self {
            palette,
            ground: if layout.is_null() {
                None
            } else {
                crate::backdrop::kept_pixels(layout, dark)
                    .map(|(pixels, panels)| (pixels.into(), panels))
            },
        }
    }
}

/// The picture for a window of `w` by `h` pixels at `scale`.
pub(super) fn draw(wear: &Wear, (w, h): (u32, u32), scale: f32) -> RgbaImage {
    let glass = &wear.palette.glass;
    let mut picture = match &wear.ground {
        Some((image, _)) => {
            let filter = image::imageops::FilterType::Triangle;
            image.resize_exact(w, h, filter).into_rgba8()
        }
        None => RgbaImage::from_pixel(w, h, image::Rgba(bytes(glass.ground))),
    };
    let share = wear.ground.as_ref().map_or(1.0, |(_, panels)| *panels);
    // As a panel of the program; the words stay readable on any photo.
    let card = Color {
        a: share.max(0.8),
        ..wear.palette.bg_base
    };
    let middle = (w as f32 / 2.0, h as f32 / 2.0);
    let half = (CARD.0 * scale / 2.0, CARD.1 * scale / 2.0);
    cover(&mut picture, middle, half, card, |x, y| {
        let r = CORNER * scale;
        let (dx, dy) = (x.abs() - half.0 + r, y.abs() - half.1 + r);
        dx.max(0.0).hypot(dy.max(0.0)) + dx.max(dy).min(0.0) - r
    });
    let cross = (w as f32 - CROSS.0 * scale, CROSS.1 * scale);
    let arm = 5.0 * scale;
    cover(
        &mut picture,
        cross,
        (arm + 2.0, arm + 2.0),
        glass.ink,
        |x, y| {
            let (a, b) = ((x + y).abs(), (x - y).abs());
            let line = a.min(b) / std::f32::consts::SQRT_2 - 0.55 * scale;
            line.max(x.abs().max(y.abs()) - arm)
        },
    );
    picture
}

/// Lays `colour` on what is inside of a shape: `far` is how far a point is from
/// its edge, less than zero inside.
fn cover(
    picture: &mut RgbaImage,
    (cx, cy): (f32, f32),
    half: (f32, f32),
    colour: Color,
    far: impl Fn(f32, f32) -> f32,
) {
    let range = |c: f32, half: f32, end: u32| {
        let from = (c - half - 1.0).max(0.0) as u32;
        from.min(end)..((c + half + 2.0).max(0.0) as u32).min(end)
    };
    let to = bytes(colour);
    for y in range(cy, half.1, picture.height()) {
        for x in range(cx, half.0, picture.width()) {
            let edge = far(x as f32 + 0.5 - cx, y as f32 + 0.5 - cy);
            let share = (0.5 - edge).clamp(0.0, 1.0) * colour.a;
            let pixel = picture.get_pixel_mut(x, y);
            for (from, to) in pixel.0.iter_mut().zip(to).take(3) {
                *from = (f32::from(*from) * (1.0 - share) + f32::from(to) * share).round() as u8;
            }
        }
    }
}

fn bytes(colour: Color) -> [u8; 4] {
    [colour.b, colour.g, colour.r, 1.0].map(|part| (part.clamp(0.0, 1.0) * 255.0).round() as u8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_card_stands_in_the_middle_of_the_ground() {
        let palette = *ThemeKind::Dark.palette_base();
        let ground = image::Rgba([10, 20, 30, 255]);
        let wear = Wear {
            palette,
            ground: Some((RgbaImage::from_pixel(8, 5, ground).into(), 1.0)),
        };
        let picture = draw(&wear, (900, 600), 1.5);
        assert_eq!(picture.get_pixel(5, 5), &ground);
        assert_eq!(picture.get_pixel(450, 300).0, bytes(palette.bg_base));
        // Its corner is round, its edge is not.
        let (left, top) = (450 - 300, 300 - 69);
        assert_eq!(picture.get_pixel(left, top), &ground);
        assert_ne!(picture.get_pixel(left + 2, 300), &ground);
    }

    #[test]
    fn a_window_smaller_than_the_card_is_drawn_too() {
        let wear = Wear {
            palette: *ThemeKind::Light.palette_base(),
            ground: None,
        };
        assert_eq!(draw(&wear, (200, 60), 2.0).dimensions(), (200, 60));
    }
}
