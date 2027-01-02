//! The layers of the ring. What is soft is painted small and enlarged; only the
//! bright arc, the sign and the words have all the pixels of the screen.

use super::layer::{Layer, paint, step};
use super::shades::{DARK, LIGHT, Rgb, Shade, Shades};

/// The layers of one state of the ring.
pub(crate) struct State {
    pub(crate) base: Layer,
    pub(crate) arc: Layer,
    pub(crate) smoke: [Layer; 2],
}

/// How the ring stands in a window of so many pixels.
#[derive(Clone, Copy, PartialEq)]
pub(crate) struct Stand {
    pub(crate) window: (u32, u32),
    pub(crate) scale: f32,
    pub(crate) dark: bool,
}

/// How far the ring reaches, in radiuses.
const REACH: f32 = 2.3;
/// The soft part: so many of its pixels for a radius.
const SOFT: f32 = 64.0;
const HAZE: f32 = 50.0;
/// The disc has one colour so far from its middle, in radiuses.
pub(super) const FLAT: f32 = 0.79;
/// The ground is painted so many times smaller than the window.
const COARSE: f32 = 8.0;
/// The ground drifts: it is larger than the window.
pub(super) const ROOM: f32 = 1.34;

impl Stand {
    /// The radius in pixels: most of a small window, not all of a large one.
    pub(crate) fn radius(self) -> f32 {
        let least = self.window.0.min(self.window.1) as f32 / self.scale;
        ((least * 0.31).clamp(96.0, 260.0) * self.scale).round()
    }

    fn shades(self) -> &'static Shades {
        if self.dark { &DARK } else { &LIGHT }
    }

    pub(super) fn disc(self) -> Rgb {
        self.shades().disc
    }

    /// Of the name and of what is less important.
    pub(super) fn inks(self) -> (Rgb, Rgb) {
        let shades = self.shades();
        (shades.ink, shades.detail)
    }

    pub(crate) fn state(self, ready: bool) -> State {
        let shades = self.shades();
        let shade = if ready { &shades.ready } else { &shades.loads };
        State {
            base: self.base(shade, shades.disc),
            arc: self.arc(shade),
            smoke: [(0.62, 1.9), (0.5, -1.5)]
                .into_iter()
                .zip(shade.smoke)
                .map(|(kind, colour)| self.smoke(kind, colour, shades.adds))
                .collect::<Vec<_>>()
                .try_into()
                .ok()
                .expect("two"),
        }
    }

    /// What fills the window behind the ring.
    pub(crate) fn ground(self) -> Layer {
        let shade = self.shades();
        let (w, h) = (self.window.0 as f32, self.window.1 as f32);
        let size = ((w / COARSE).ceil() as u32, (h / COARSE).ceil() as u32);
        let radius = self.radius();
        // The clouds belong to the ring: in a wide window they stay by it.
        let wide = (w / radius / 2.4).max(1.0);
        let far = (h / radius / 2.4).max(1.0);
        let [blue, left, right] = shade.clouds;
        paint(size, (w, h), |x, y, mix| {
            let (u, v) = (x / radius / wide, y / radius / far);
            let cloud =
                |cx: f32, cy: f32, wide: f32| (-((u - cx).powi(2) + (v - cy).powi(2)) / wide).exp();
            mix(shade.ground, 1.0);
            mix(blue, 0.95 * cloud(0.45, -1.05, 0.62));
            mix(left, 0.8 * cloud(-1.25, -0.35, 0.5));
            mix(right, 0.8 * cloud(1.25, 1.35, 0.6));
        })
        .at((0.0, 0.0), (ROOM, ROOM))
    }

    fn base(self, shade: &Shade, disc: Rgb) -> Layer {
        let side = (2.0 * REACH * SOFT) as u32;
        let whole = 2.0 * REACH * self.radius();
        paint((side, side), (2.0 * REACH, 2.0 * REACH), |u, v, mix| {
            let r = u.hypot(v) + 1e-6;
            if r > REACH {
                return;
            }
            let (d, up) = (r - 1.0, -v / r);
            let low = step(0.35, -0.6, up);
            // Nothing is left of it where the picture ends.
            let fall = (-d.max(0.0) / 0.32).exp() * step(REACH, 1.7, r);
            mix(shade.halo, 0.85 * fall * (0.45 + 0.55 * low));
            // The disc: sharp above, where the arc is, and soft below.
            let edge = 0.03 + 0.17 * low;
            mix(disc, step(edge * 0.55, -edge, d));
            let ends = (-((up + 0.12) / 0.34).powi(2)).exp();
            // The middle of the disc has one colour: the words stand on it.
            let rim = step(FLAT, 0.94, r);
            mix(
                shade.side,
                0.85 * rim * ends * (-(d - 0.005).abs() / 0.055).exp(),
            );
            let top = step(-0.02, 0.42, up);
            let close = if d < 0.0 { d / 0.07 } else { -d / 0.12 };
            mix(shade.near, 0.8 * rim * top * close.exp());
        })
        .over((whole, whole), (0.0, 0.0))
    }

    fn arc(self, shade: &Shade) -> Layer {
        let radius = self.radius();
        let band = 0.11;
        let (w, h) = (2.0 * (1.0 + band) * radius, (1.0 + 2.0 * band) * radius);
        let size = (w.ceil() as u32, h.ceil() as u32);
        // The arc is the upper half: its middle is above that of the ring.
        let above = -0.5;
        // A line thinner than two pixels would be grey.
        let line = (0.0085f32).max(1.0 / radius);
        let (w, h) = (size.0 as f32 / radius, size.1 as f32 / radius);
        paint(size, (w, h), |u, v, mix| {
            let v = v + above;
            let r = u.hypot(v);
            let (d, up) = (r - 1.0, -v / (r + 1e-6));
            if d.abs() > band {
                return;
            }
            let end = step(band, 0.6 * band, d.abs());
            let top = step(-0.02, 0.42, up);
            mix(shade.glow, 0.95 * end * top * (-d.abs() / 0.018).exp());
            let line = (-(d / line).powi(2)).exp();
            mix(shade.core, 1.15 * step(0.0, 0.3, up) * line);
        })
        .over(
            (size.0 as f32, size.1 as f32),
            (0.0, (above * radius).round()),
        )
    }

    fn smoke(self, (most, turn): (f32, f32), colour: Rgb, adds: bool) -> Layer {
        let side = (2.0 * HAZE) as u32;
        let whole = 2.0 * self.radius();
        let mut layer = paint((side, side), (2.0, 2.0), |u, v, mix| {
            let r = u.hypot(v);
            let y = r * (v.atan2(u) - turn * r).sin();
            let share = most * (-(y / 0.24).powi(2)).exp() * step(0.98, 0.3, r);
            mix(colour, if adds { share } else { share * 0.34 });
        });
        if adds {
            for pixel in layer.pixels.chunks_exact_mut(4) {
                pixel[3] = 0;
            }
        }
        layer.over((whole, whole), (0.0, 0.0))
    }
}
