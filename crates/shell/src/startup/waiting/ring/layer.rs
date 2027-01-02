//! One picture of the ring, in premultiplied BGRA, and how it is painted.

use super::shades::Rgb;

/// One picture, and where it stands: its middle and its size in pixels of the
/// window, from the middle of the ring.
pub(crate) struct Layer {
    pub(crate) size: (u32, u32),
    pub(crate) pixels: Vec<u8>,
    pub(crate) middle: (f32, f32),
    pub(crate) scale: (f32, f32),
}

impl Layer {
    /// Its size in the window.
    pub(super) fn seen(&self) -> (f32, f32) {
        let (w, h) = self.size;
        (w as f32 * self.scale.0, h as f32 * self.scale.1)
    }

    /// A picture with all the pixels of the screen, in the middle of the ring.
    pub(super) fn whole(size: (u32, u32), pixels: Vec<u8>) -> Self {
        Self {
            size,
            pixels,
            middle: (0.0, 0.0),
            scale: (1.0, 1.0),
        }
    }

    pub(super) fn at(mut self, middle: (f32, f32), grow: (f32, f32)) -> Self {
        self.middle = middle;
        self.scale = (self.scale.0 * grow.0, self.scale.1 * grow.1);
        self
    }

    pub(super) fn over(mut self, whole: (f32, f32), middle: (f32, f32)) -> Self {
        let (w, h) = (self.size.0 as f32, self.size.1 as f32);
        self.scale = (whole.0 / w, whole.1 / h);
        self.middle = middle;
        self
    }
}

/// A picture of `size` pixels that shows `view` of the plane around its middle.
/// `each` lays colours over one another at a point of it.
pub(super) fn paint(
    size: (u32, u32),
    view: (f32, f32),
    each: impl Fn(f32, f32, &mut dyn FnMut(Rgb, f32)),
) -> Layer {
    let (w, h) = size;
    let mut pixels = Vec::with_capacity((w * h * 4) as usize);
    // A slow change of a dark colour shows as steps; a little noise hides them.
    let mut noise = 0x9e37_79b9u32;
    for y in 0..h {
        for x in 0..w {
            let u = ((x as f32 + 0.5) / w as f32 - 0.5) * view.0;
            let v = ((y as f32 + 0.5) / h as f32 - 0.5) * view.1;
            let (mut to, mut a) = ([0f32; 3], 0f32);
            each(u, v, &mut |colour, share| {
                let share = share.clamp(0.0, 1.0);
                for (to, from) in to.iter_mut().zip(colour) {
                    *to = *to * (1.0 - share) + from * share;
                }
                a = a * (1.0 - share) + share;
            });
            noise ^= noise << 13;
            noise ^= noise >> 17;
            noise ^= noise << 5;
            let grain = (noise >> 24) as f32 / 255.0 - 0.5;
            let most = a * 255.0;
            let part = |it: f32| {
                // A whole number, as the disc below the words, stays as it is.
                let grain = if it.fract().abs() < 1e-3 { 0.0 } else { grain };
                (it + grain).round().clamp(0.0, most.round()) as u8
            };
            pixels.extend([part(to[2]), part(to[1]), part(to[0]), most.round() as u8]);
        }
    }
    Layer {
        size,
        pixels,
        middle: (0.0, 0.0),
        scale: (view.0 / w as f32, view.1 / h as f32),
    }
}

pub(super) fn step(from: f32, to: f32, at: f32) -> f32 {
    let t = ((at - from) / (to - from)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}
