//! What stands above the haze: the sign of the program and the cross.

use super::art::Stand;
use super::layer::Layer;
use crate::ui::titlebar::CROSS;

static DARK: &[u8] = include_bytes!("../../../../assets/icons/shield-dark.svg");
static LIGHT: &[u8] = include_bytes!("../../../../assets/icons/shield-light.svg");

impl Stand {
    /// The shield, `high` pixels high, its middle `down` from that of the ring.
    pub(crate) fn sign(self, (down, high): (f32, f32)) -> Option<Layer> {
        let svg = if self.dark { DARK } else { LIGHT };
        let tree =
            usvg::Tree::from_data(svg, &usvg::Options::default(), &usvg::Resolvers::default())
                .ok()?;
        let size = tree.size();
        let scale = high / size.height();
        let (w, h) = ((size.width() * scale).ceil() as u32, high.ceil() as u32);
        let mut picture = resvg::tiny_skia::Pixmap::new(w, h)?;
        let scale = resvg::tiny_skia::Transform::from_scale(scale, scale);
        resvg::render(&tree, scale, &mut picture.as_mut());
        let mut pixels = picture.take();
        // Premultiplied RGBA to BGRA.
        for pixel in pixels.chunks_exact_mut(4) {
            pixel.swap(0, 2);
        }
        let mut layer = Layer::whole((w, h), pixels);
        layer.middle = (0.0, down);
        Some(layer)
    }

    /// Where the window of the program has its own: while the ground between them
    /// dissolves both are seen.
    pub(crate) fn cross(self) -> Layer {
        let arm = 5.0 * self.scale;
        let side = (2.0 * arm + 4.0) as u32;
        let ink = self.inks().0;
        let mut pixels = Vec::with_capacity((side * side * 4) as usize);
        for y in 0..side {
            for x in 0..side {
                let at = |it: u32| it as f32 + 0.5 - side as f32 / 2.0;
                let (x, y) = (at(x), at(y));
                let line = (x + y).abs().min((x - y).abs()) / std::f32::consts::SQRT_2;
                let edge = (line - 0.55 * self.scale).max(x.abs().max(y.abs()) - arm);
                let share = (0.5 - edge).clamp(0.0, 1.0);
                let [r, g, b] = ink.map(|part| (part * share) as u8);
                pixels.extend([b, g, r, (255.0 * share) as u8]);
            }
        }
        let mut layer = Layer::whole((side, side), pixels);
        let (w, h) = (self.window.0 as f32, self.window.1 as f32);
        layer.middle = (
            w / 2.0 - CROSS.0 * self.scale,
            CROSS.1 * self.scale - h / 2.0,
        );
        layer
    }
}
