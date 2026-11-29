//! Command snapshots expand nested layers in compositing order.

use super::*;

pub(crate) fn quads(scene: &Scene) -> Vec<Quad> {
    fn collect(scene: &Scene, parent: &[DrawOrder], out: &mut Vec<(Vec<DrawOrder>, Quad)>) {
        let layers = scene.layer_contents();
        for batch in scene.batches() {
            match batch {
                PrimitiveBatch::Quads(range) => {
                    for q in scene.quads[range].iter().copied() {
                        let mut key = parent.to_vec();
                        key.extend([q.order, 1]);
                        out.push((key, q));
                    }
                }
                PrimitiveBatch::Layer(at) => {
                    if let Some(layer) = layers.get(at) {
                        let mut key = parent.to_vec();
                        key.extend([scene.book.layers[at].order, 8, at as DrawOrder]);
                        collect(layer.scene(), &key, out);
                    }
                }
                _ => {}
            }
        }
    }
    let mut out = Vec::new();
    collect(scene, &[], &mut out);
    // Preserve equal overlap orders: independent primitives may batch in
    // either order, including transformed geometry outside the viewport.
    let mut keys: Vec<_> = out.iter().map(|(key, _)| key.clone()).collect();
    keys.sort_unstable();
    keys.dedup();
    out.into_iter()
        .map(|(key, mut q)| {
            q.order = keys.binary_search(&key).unwrap() as DrawOrder;
            q
        })
        .collect()
}

pub(crate) fn paths(scene: &Scene) -> Vec<Path<ScaledPixels>> {
    let mut out = Vec::new();
    for batch in scene.batches() {
        match batch {
            PrimitiveBatch::Paths(range) => out.extend_from_slice(&scene.paths[range]),
            PrimitiveBatch::Layer(at) => {
                if let Some(layer) = scene.layer(at) {
                    out.extend(paths(layer.scene()));
                }
            }
            _ => {}
        }
    }
    out
}

pub(crate) fn underlines(scene: &Scene) -> Vec<Underline> {
    let mut out = Vec::new();
    for batch in scene.batches() {
        match batch {
            PrimitiveBatch::Underlines(range) => out.extend_from_slice(&scene.underlines[range]),
            PrimitiveBatch::Layer(at) => {
                if let Some(layer) = scene.layer(at) {
                    out.extend(underlines(layer.scene()));
                }
            }
            _ => {}
        }
    }
    out
}

/// KaminIDE patch: the primitives of `scene` in the order its batches draw
/// them, a retained layer's in its place (`Window::painted_sequence`): each
/// as its debug form without its draw order, with its bounds within its
/// content mask.
#[cfg(any(test, feature = "test-support"))]
pub(crate) fn draw_sequence(scene: &Scene, out: &mut Vec<(String, Bounds<ScaledPixels>)>) {
    fn push(out: &mut Vec<(String, Bounds<ScaledPixels>)>, kind: &str, mut p: Primitive) {
        // An equivalent translation may live in bounds or in the matrix.
        let geometry = match &mut p {
            Primitive::Quad(q) => Some((&mut q.bounds, &mut q.transformation)),
            Primitive::Gradient(g) => Some((&mut g.quad.bounds, &mut g.quad.transformation)),
            Primitive::MonochromeSprite(q) => Some((&mut q.bounds, &mut q.transformation)),
            Primitive::SubpixelSprite(q) => Some((&mut q.bounds, &mut q.transformation)),
            Primitive::PolychromeSprite(q) => Some((&mut q.bounds, &mut q.transformation)),
            _ => None,
        };
        if let Some((bounds, matrix)) = geometry
            && matrix.rotation_scale == [[1., 0.], [0., 1.]]
        {
            bounds.origin += point(
                ScaledPixels(matrix.translation[0]),
                ScaledPixels(matrix.translation[1]),
            );
            matrix.translation = [0., 0.];
        }
        let text = match &p {
            Primitive::Shadow(x) => format!("{x:?}"),
            Primitive::Quad(x) => format!("{x:?}"),
            Primitive::Gradient(x) => format!("{x:?}"),
            Primitive::Path(x) => format!("{x:?}"),
            Primitive::Underline(x) => format!("{x:?}"),
            Primitive::MonochromeSprite(x) => format!("{x:?}"),
            Primitive::SubpixelSprite(x) => format!("{x:?}"),
            Primitive::PolychromeSprite(x) => format!("{x:?}"),
            Primitive::Surface(x) => format!("{x:?}"),
        };
        let text = match text.find("order: ") {
            Some(at) => {
                let rest = &text[at..];
                let end = rest.find(", ").map_or(rest.len(), |e| e + 2);
                format!("{}{}", &text[..at], &rest[end..])
            }
            None => text,
        };
        let ink = placed_bounds(&p).intersect(&p.content_mask().bounds);
        out.push((format!("{kind} {text}"), ink));
    }
    for batch in scene.batches() {
        match batch {
            PrimitiveBatch::Shadows(r) => scene.shadows[r]
                .iter()
                .for_each(|p| push(out, "shadow", (*p).into())),
            PrimitiveBatch::Quads(r) => scene.quads[r].iter().for_each(|p| {
                if p.is_analytic_gradient() {
                    let mut quad = *p;
                    let gradient = scene.gradient(quad.background.stop_count).unwrap().clone();
                    quad.background.stop_count = 0;
                    push(
                        out,
                        "gradient",
                        Primitive::Gradient(GradientQuad { quad, gradient }),
                    );
                } else {
                    push(out, "quad", (*p).into());
                }
            }),
            PrimitiveBatch::Paths(r) => scene.paths[r]
                .iter()
                .for_each(|p| push(out, "path", p.clone().into())),
            PrimitiveBatch::Underlines(r) => scene.underlines[r]
                .iter()
                .for_each(|p| push(out, "underline", p.clone().into())),
            PrimitiveBatch::MonochromeSprites { range, .. } => scene.monochrome_sprites[range]
                .iter()
                .for_each(|p| push(out, "glyph", p.clone().into())),
            PrimitiveBatch::SubpixelSprites { range, .. } => scene.subpixel_sprites[range]
                .iter()
                .for_each(|p| push(out, "subpixel", p.clone().into())),
            PrimitiveBatch::PolychromeSprites { range, .. } => scene.polychrome_sprites[range]
                .iter()
                .for_each(|p| push(out, "image", p.clone().into())),
            PrimitiveBatch::Surfaces(r) => scene.surfaces[r]
                .iter()
                .for_each(|p| push(out, "surface", p.clone().into())),
            PrimitiveBatch::Layer(at) => {
                if let Some(layer) = scene.layer(at) {
                    out.push(("layer".into(), Bounds::default()));
                    draw_sequence(layer.scene(), out);
                    out.push(("end layer".into(), Bounds::default()));
                }
            }
        }
    }
}
