//! Turns a photo into the picture behind the window: small, blurred, with its
//! brightness held in a range where text on it stays readable.
//!
//! This is done once for a choice of the person. Painting shows cuts of the
//! result and blurs nothing.

use image::RgbaImage;

/// The window width for which the blur of the settings is meant.
const REFERENCE_WIDTH: f32 = 1920.0;

/// What the person chose, as far as the pixels depend on it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Recipe {
    /// Radius of the blur in points of a window of the reference width.
    pub blur: f32,
    /// How far the picture steps back from the panels, 0 to 100.
    pub depth: f32,
    pub dark: bool,
    /// The longer side of the result in pixels.
    pub longest: u32,
}

/// The picture as rows of BGRA, the order of the atlas.
pub(crate) fn prepare(photo: &RgbaImage, recipe: Recipe) -> RgbaImage {
    let (w, h) = photo.dimensions();
    let scale = (recipe.longest as f32 / w.max(h) as f32).min(1.0);
    let side = |v: u32| ((v as f32 * scale).round() as u32).max(1);
    let mut small = image::imageops::thumbnail(photo, side(w), side(h));
    let radius = recipe.blur * small.width() as f32 / REFERENCE_WIDTH * 0.58;
    let blurred = blur(&small, (radius.round() as usize).max(1));
    tone(&mut small, &blurred, recipe);
    small
}

/// The picture of `colours`, rows of red, green and blue from 0 to 1.
pub(crate) fn toned(colours: &[f32], (w, h): (u32, u32), recipe: Recipe) -> RgbaImage {
    let mut picture = RgbaImage::new(w, h);
    tone(&mut picture, colours, recipe);
    picture
}

fn tone(picture: &mut RgbaImage, colours: &[f32], recipe: Recipe) {
    let tone = Tone::new(recipe);
    let mut noise = 0x9e37_79b9_u32;
    for (pixel, colour) in picture.pixels_mut().zip(colours.chunks_exact(3)) {
        // A value between two levels becomes one of them by chance: the mean of
        // neighbours keeps it, and the window reads the picture as such a mean.
        noise ^= noise << 13;
        noise ^= noise >> 17;
        noise ^= noise << 5;
        let chance = noise as f32 / u32::MAX as f32;
        let [r, g, b] = tone
            .apply([colour[0], colour[1], colour[2]])
            .map(|v| (v * 255.0 + chance).clamp(0.0, 255.0) as u8);
        pixel.0 = [b, g, r, 255];
    }
}

/// The range of brightness and the strength of colour.
struct Tone {
    dark: bool,
    low: f32,
    high: f32,
    depth: f32,
}

impl Tone {
    fn new(recipe: Recipe) -> Self {
        let depth = (recipe.depth / 100.0).clamp(0.0, 1.0);
        let (low, high) = if recipe.dark {
            (0.135 - 0.085 * depth, 0.78 - 0.48 * depth)
        } else {
            (0.9 - 0.24 * depth, 0.965)
        };
        Self {
            dark: recipe.dark,
            low,
            high,
            depth,
        }
    }

    fn apply(&self, colour: [f32; 3]) -> [f32; 3] {
        let [r, g, b] = colour;
        let light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let curve = if self.dark { 1.04 } else { 0.8 };
        let target = self.low + (self.high - self.low) * light.powf(curve);
        if self.dark {
            // Deep shadows keep less colour: there it reads as dirt.
            let strength = 0.92 * (0.55 + light * 2.0).min(1.0);
            let gain = target / light.max(0.06);
            colour.map(|v| (light + (v - light) * strength) * gain)
        } else {
            let strength = 1.1 * (0.3 + 0.3 * self.depth);
            colour.map(|v| target + (v - light) * strength)
        }
    }
}

/// Three box passes come close to a Gaussian. Their price does not depend on
/// the radius. The result is RGB from 0 to 1.
fn blur(image: &RgbaImage, radius: usize) -> Vec<f32> {
    let (w, h) = (image.width() as usize, image.height() as usize);
    let mut from: Vec<f32> = image
        .pixels()
        .flat_map(|p| [p.0[0], p.0[1], p.0[2]].map(|v| f32::from(v) / 255.0))
        .collect();
    let mut to = vec![0.0; from.len()];
    for _ in 0..3 {
        box_pass(&from, &mut to, [w, h], [3, w * 3], radius);
        box_pass(&to, &mut from, [h, w], [w * 3, 3], radius);
    }
    from
}

/// The mean of `2 * radius + 1` neighbours along lines of `count[0]` pixels.
/// Past an end the last pixel of the line goes on.
fn box_pass(from: &[f32], to: &mut [f32], count: [usize; 2], step: [usize; 2], radius: usize) {
    let ([along, lines], [next, line]) = (count, step);
    let share = 1.0 / (2 * radius + 1) as f32;
    for start in (0..lines).flat_map(|n| (0..3).map(move |channel| n * line + channel)) {
        let at = |i: usize| from[start + i.min(along - 1) * next];
        let mut sum = at(0) * radius as f32 + (0..=radius).map(at).sum::<f32>();
        for i in 0..along {
            to[start + i * next] = sum * share;
            sum += at(i + radius + 1) - at(i.saturating_sub(radius));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NIGHT: Recipe = Recipe {
        blur: 44.0,
        depth: 40.0,
        dark: true,
        longest: 96,
    };

    fn halves() -> RgbaImage {
        RgbaImage::from_fn(192, 120, |x, _| {
            image::Rgba(if x < 96 { [255; 4] } else { [0, 0, 0, 255] })
        })
    }

    fn light(p: &image::Rgba<u8>) -> f32 {
        let [b, g, r, _] = p.0.map(|v| f32::from(v) / 255.0);
        0.2126 * r + 0.7152 * g + 0.0722 * b
    }

    #[test]
    fn the_picture_is_small_opaque_and_keeps_its_shape() {
        let out = prepare(&halves(), NIGHT);
        assert_eq!(out.dimensions(), (96, 60));
        assert!(out.pixels().all(|p| p.0[3] == 255));
    }

    #[test]
    fn a_hard_edge_becomes_an_even_slope() {
        let recipe = Recipe {
            blur: 200.0,
            ..NIGHT
        };
        let out = prepare(&halves(), recipe);
        let row: Vec<f32> = (0..96).map(|x| light(out.get_pixel(x, 30))).collect();
        let step = row
            .windows(2)
            .map(|p| (p[0] - p[1]).abs())
            .fold(0.0, f32::max);
        assert!(row[0] > 3.0 * row[95], "{} {}", row[0], row[95]);
        assert!(step < 0.06, "a step of {step}");
    }

    #[test]
    fn text_stays_readable_on_white_and_on_black_photos() {
        for (value, dark) in [(255, true), (0, true), (255, false), (0, false)] {
            let plain = RgbaImage::from_pixel(64, 40, image::Rgba([value, value, value, 255]));
            let out = prepare(&plain, Recipe { dark, ..NIGHT });
            let seen = light(out.get_pixel(20, 20));
            // White text needs a dark ground, black text a light one.
            assert!(
                if dark { seen < 0.62 } else { seen > 0.78 },
                "{value} {dark} {seen}"
            );
        }
    }

    #[test]
    fn a_red_photo_is_red_in_the_order_of_the_atlas() {
        let red = RgbaImage::from_pixel(64, 40, image::Rgba([220, 30, 30, 255]));
        let [b, _, r, _] = prepare(&red, NIGHT).get_pixel(9, 9).0;
        assert!(r > b + 40, "{r} {b}");
    }

    #[test]
    fn a_line_shorter_than_the_radius_is_averaged_without_a_panic() {
        let tiny = RgbaImage::from_pixel(3, 2, image::Rgba([90, 90, 90, 255]));
        let out = blur(&tiny, 40);
        assert!(out.iter().all(|v| (v - 90.0 / 255.0).abs() < 1e-3));
    }
}
