//! Chat identity. Each swatch pairs the index of a persisted SESSION_COLORS
//! value with its light-theme tone. The order here is the order in the menu.
//! The browser consumes the same pairs and mix weights via design-tokens.mjs.

use crate::{Color, Palette, palette::contrast};

pub const SWATCHES: [(usize, &str); 8] = [
    (0, "#1e66f5"), // blue
    (1, "#40a02b"), // green
    (2, "#df8e1d"), // yellow
    (6, "#fe640b"), // peach
    (3, "#d20f39"), // red
    (4, "#8839ef"), // mauve
    (5, "#179299"), // teal
    (7, "#ea76cb"), // pink
];

pub const INK_LIGHT: f32 = 0.52;
pub const GROUND_LIGHT: f32 = 0.42;
pub const INK_DARK: f32 = 0.88;
pub const GROUND_DARK: f32 = 0.34;
pub const SHADE_DARK: f32 = 0.32;

/// Use the more legible end of the theme's pill pair. An extension may
/// supply two similar colours, so check the contrast on this actual tile.
pub fn check_ink(p: &Palette, fill: Color) -> Color {
    let best = |a: Color, b: Color| {
        if contrast(a, fill) >= contrast(b, fill) {
            a
        } else {
            b
        }
    };
    let ink = best(p.pill.over(fill), p.pill_ink.over(fill));
    if contrast(ink, fill) >= 3.0 {
        ink
    } else {
        best(Color::hex(0), Color::hex(0xffffff))
    }
}
