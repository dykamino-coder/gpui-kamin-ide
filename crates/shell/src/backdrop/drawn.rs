//! Backgrounds without a photo: a colour, a gradient, or a light in the top
//! left and in the bottom right corner.

use super::look::{Kind, Look};
use super::tint::{Tint, mix};
use gpui::RenderImage;
use image::RgbaImage;
use std::sync::{Arc, LazyLock};

/// Ready colours for the Style window.
const COLOURS: [(&str, u32); 10] = [
    ("Graphite", 0x22252b),
    ("Night", 0x141b2d),
    ("Navy", 0x1c2f57),
    ("Ocean", 0x12424f),
    ("Pine", 0x17392b),
    ("Olive", 0x3b3f22),
    ("Clay", 0x5a3526),
    ("Wine", 0x4a1a2a),
    ("Plum", 0x35204d),
    ("Stone", 0x5b5f66),
];

const GRADIENTS: [(&str, u32, u32); 10] = [
    ("Dawn", 0x2b3a67, 0xe8a87c),
    ("Reef", 0x0f4c5c, 0x7fd1ae),
    ("Plum", 0x3a1c5c, 0xe29cbd),
    ("Ember", 0x3b1414, 0xf08a4b),
    ("Moss", 0x16321f, 0xb5c77a),
    ("Ink", 0x0b1730, 0x4f6fbf),
    ("Sand", 0x5b4636, 0xe6cfa7),
    ("Steel", 0x1f2933, 0x8fa3b5),
    ("Orchid", 0x4b2a6b, 0x8fb5ff),
    ("Rose", 0x5a1f33, 0xf3b6a5),
];

const LIGHTS: [(&str, u32, u32); 10] = [
    ("Neon", 0x4f7cff, 0xff5fa2),
    ("Aurora", 0x2fd6a3, 0x5a5cff),
    ("Coral", 0xff7a59, 0x7b4dff),
    ("Lagoon", 0x25b8d9, 0x1f9f7c),
    ("Gold", 0xf2b84b, 0xb0413e),
    ("Berry", 0xd94f9a, 0x3a58d6),
    ("Fern", 0x7cc46b, 0x1b7f8c),
    ("Violet", 0x9b6bff, 0x2b90d9),
    ("Copper", 0xc9784a, 0x3c5a70),
    ("Frost", 0xa9c8e8, 0x7d8bb0),
];

/// A ready background: its name, its colours and how it looks.
pub(crate) struct Ready {
    pub(crate) name: &'static str,
    pub(crate) colours: Vec<Tint>,
    pub(crate) small: Arc<RenderImage>,
}

/// The ready backgrounds of a kind; a photo has none here.
pub(crate) fn ready(kind: Kind, dark: bool) -> &'static [Ready] {
    static MADE: LazyLock<[Vec<Ready>; 6]> = LazyLock::new(|| {
        let of = |kind, dark| {
            let make = |name, colours: Vec<Tint>| Ready {
                small: small(kind, &colours, dark),
                name,
                colours,
            };
            let two = |(name, a, b)| make(name, vec![Tint::hex(a), Tint::hex(b)]);
            match kind {
                Kind::Photo => Vec::new(),
                Kind::Colour => (COLOURS.into_iter())
                    .map(|(name, a)| make(name, vec![Tint::hex(a)]))
                    .collect(),
                Kind::Gradient => GRADIENTS.into_iter().map(two).collect(),
                Kind::Corners => LIGHTS.into_iter().map(two).collect(),
            }
        };
        [
            of(Kind::Colour, true),
            of(Kind::Gradient, true),
            of(Kind::Corners, true),
            of(Kind::Colour, false),
            of(Kind::Gradient, false),
            of(Kind::Corners, false),
        ]
    });
    let place = match kind {
        Kind::Photo => return &[],
        Kind::Colour => 0,
        Kind::Gradient => 1,
        Kind::Corners => 2,
    };
    &MADE[place + if dark { 0 } else { 3 }]
}

fn small(kind: Kind, colours: &[Tint], dark: bool) -> Arc<RenderImage> {
    let (w, h) = (75, 50);
    let pixels = draw(kind, colours, 60.0, dark, (w, h));
    let mut picture = RgbaImage::new(w, h);
    for (pixel, colour) in picture.pixels_mut().zip(pixels.chunks_exact(3)) {
        let [r, g, b] = [colour[0], colour[1], colour[2]].map(|v| (v * 255.0).round() as u8);
        pixel.0 = [b, g, r, 255];
    }
    super::kept::picture(picture)
}

/// The background of `look` as rows of red, green and blue from 0 to 1.
pub(super) fn pixels(look: &Look, dark: bool, size: (u32, u32)) -> Vec<f32> {
    draw(look.kind, look.colours(), look.reach, dark, size)
}

fn draw(kind: Kind, colours: &[Tint], reach: f32, dark: bool, (w, h): (u32, u32)) -> Vec<f32> {
    let first = colours.first().map_or([0.0; 3], |tint| tint.light());
    let last = colours.last().map_or(first, |tint| tint.light());
    let ground = mix(
        if dark { [0.03; 3] } else { [0.96; 3] },
        mix(first, last, 0.5),
        0.14,
    );
    // Half of the way to the other corner to a little past it.
    let far = 0.55 + reach.clamp(0.0, 100.0) / 100.0 * 0.85;
    let light = |x: f32, y: f32| (1.0 - smooth(x.hypot(y) / far)).powf(1.2);
    let at = |i: u32, of: u32| (i as f32 + 0.5) / of as f32;
    (0..h)
        .flat_map(|y| (0..w).map(move |x| (at(x, w), at(y, h))))
        .flat_map(|(x, y)| match kind {
            Kind::Photo | Kind::Colour => first,
            Kind::Gradient => mix(first, last, smooth((x + y) / 2.0)),
            Kind::Corners => {
                let lit = mix(ground, first, light(x, y));
                mix(lit, last, light(1.0 - x, 1.0 - y))
            }
        })
        .collect()
}

/// From 0 to 1 without a bend at the ends.
fn smooth(share: f32) -> f32 {
    let x = share.clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RED: Tint = Tint::hex(0xff0000);
    const BLUE: Tint = Tint::hex(0x0000ff);

    fn corners_of(kind: Kind, reach: f32) -> [[f32; 3]; 4] {
        let (w, h) = (64, 40);
        let all = draw(kind, &[RED, BLUE], reach, true, (w, h));
        assert_eq!(all.len(), (w * h * 3) as usize);
        let at = |x: u32, y: u32| {
            let i = ((y * w + x) * 3) as usize;
            [all[i], all[i + 1], all[i + 2]]
        };
        [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)]
    }

    #[test]
    fn both_colours_stand_in_their_corners() {
        for kind in [Kind::Gradient, Kind::Corners] {
            let [first, _, _, last] = corners_of(kind, 60.0);
            assert!(first[0] > 0.9 && first[2] < 0.2, "{kind:?} {first:?}");
            assert!(last[2] > 0.9 && last[0] < 0.2, "{kind:?} {last:?}");
        }
    }

    #[test]
    fn the_lights_leave_the_other_corners_to_the_ground_when_they_are_small() {
        let sum = |c: [f32; 3]| c.iter().sum::<f32>();
        let [_, near, _, _] = corners_of(Kind::Corners, 0.0);
        let [_, lit, _, _] = corners_of(Kind::Corners, 100.0);
        assert!(
            sum(near) < 0.4 && sum(lit) > sum(near) + 0.1,
            "{near:?} {lit:?}"
        );
    }

    #[test]
    fn every_kind_but_a_photo_has_ready_ones() {
        for dark in [true, false] {
            assert!(ready(Kind::Photo, dark).is_empty());
            for (kind, count) in [(Kind::Colour, 1), (Kind::Gradient, 2), (Kind::Corners, 2)] {
                let all = ready(kind, dark);
                assert_eq!(all.len(), 10);
                assert!(all.iter().all(|one| one.colours.len() == count));
            }
        }
    }
}
