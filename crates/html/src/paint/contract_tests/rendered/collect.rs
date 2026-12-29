//! The visible solid quads, raster fills and glyphs of a scene in paint order with the number
//! of their effect group; bounds after the matrix of the primitive. A group stands among the
//! quads of its scene at the mark that puts it in the frame.

use gpui::{Bounds, PaintGroup, Pixels, ScaledPixels, Scene, point, px, size};

/// The groups the marks of a scene number. The groups of the scene of a group
/// may lie in the list of the scene around it, under one numbering.
struct Groups<'a> {
    list: &'a [PaintGroup],
    shown: Vec<bool>,
}

impl<'a> Groups<'a> {
    fn of(scene: &'a Scene) -> Self {
        Self {
            list: &scene.groups,
            shown: vec![false; scene.groups.len()],
        }
    }
}

/// Device bounds of `q` under `m` (four corners).
fn placed(q: Bounds<ScaledPixels>, m: gpui::TransformationMatrix) -> Bounds<ScaledPixels> {
    let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
    for (x, y) in [
        (q.origin.x.0, q.origin.y.0),
        (q.right().0, q.origin.y.0),
        (q.origin.x.0, q.bottom().0),
        (q.right().0, q.bottom().0),
    ] {
        let p = m.apply(point(px(x), px(y)));
        let (x, y) = (f32::from(p.x), f32::from(p.y));
        (x0, y0, x1, y1) = (x0.min(x), y0.min(y), x1.max(x), y1.max(y));
    }
    Bounds::new(
        point(ScaledPixels(x0), ScaledPixels(y0)),
        size(ScaledPixels(x1 - x0), ScaledPixels(y1 - y0)),
    )
}

pub(super) fn collect(
    scene: &Scene,
    scale: f32,
    out: &mut Vec<(Bounds<Pixels>, gpui::Hsla, usize)>,
) {
    // The document paints into a scene layer the frame draws by one command.
    let layers = scene.layer_contents();
    let mut groups = 0;
    for layer in layers.iter().rev() {
        let scene = layer.scene();
        walk(scene, 0, &mut Groups::of(scene), scale, &mut groups, out);
    }
    walk(scene, 0, &mut Groups::of(scene), scale, &mut groups, out);
}

/// Paint group `at` of `within` unless its mark has shown it already.
fn enter<'a>(
    at: usize,
    within: &mut Groups<'a>,
    scale: f32,
    groups: &mut usize,
    out: &mut Vec<(Bounds<Pixels>, gpui::Hsla, usize)>,
) {
    if std::mem::replace(&mut within.shown[at], true) {
        return;
    }
    *groups += 1;
    let (inner, scene) = (*groups, &*within.list[at].scene);
    if scene.groups.is_empty() {
        walk(scene, inner, within, scale, groups, out);
    } else {
        walk(scene, inner, &mut Groups::of(scene), scale, groups, out);
    }
}

fn walk<'a>(
    scene: &'a Scene,
    group: usize,
    within: &mut Groups<'a>,
    scale: f32,
    groups: &mut usize,
    out: &mut Vec<(Bounds<Pixels>, gpui::Hsla, usize)>,
) {
    let mut labels: Vec<_> = scene
        .surfaces
        .iter()
        .filter(|label| label.group > 0)
        .map(|label| (label.order, label.group as usize - 1))
        .collect();
    labels.sort_by_key(|&(order, _)| order);
    let mut labels = labels.into_iter().peekable();
    for quad in &scene.quads {
        // The renderer draws the quads of an order before its surfaces.
        while let Some((_, at)) = labels.next_if(|&(order, _)| order < quad.order) {
            enter(at, within, scale, groups, out);
        }
        // Non-solid fills (gradients) report a negative hue.
        let color = match quad.background.as_solid() {
            Some(c) if c.a > 0. => c,
            Some(_) => continue,
            None => gpui::hsla(-1., 0., 0., 1.),
        };
        let b = placed(quad.bounds, quad.transformation);
        let visible = b.intersect(&quad.content_mask.bounds);
        if visible.size.width.0 <= 0. || visible.size.height.0 <= 0. {
            continue;
        }
        let logical = Bounds::new(
            point(
                px(visible.origin.x.0 / scale),
                px(visible.origin.y.0 / scale),
            ),
            size(
                px(visible.size.width.0 / scale),
                px(visible.size.height.0 / scale),
            ),
        );
        out.push((logical, color, group));
    }
    for (_, at) in labels {
        enter(at, within, scale, groups, out);
    }
    // Groups without a label in the scene keep their own order.
    for at in 0..scene.groups.len() {
        enter(at, within, scale, groups, out);
    }
    // Glyphs report as near-opaque black quads (text presence).
    for glyph in &scene.monochrome_sprites {
        let b = placed(glyph.bounds, glyph.transformation).intersect(&glyph.content_mask.bounds);
        if b.size.width.0 > 0. && b.size.height.0 > 0. {
            let logical = Bounds::new(
                point(px(b.origin.x.0 / scale), px(b.origin.y.0 / scale)),
                size(px(b.size.width.0 / scale), px(b.size.height.0 / scale)),
            );
            out.push((logical, gpui::hsla(0., 0., 0., 0.999), group));
        }
    }
    // Raster fills (images, rasterized gradients) report hue -2.
    for sprite in &scene.polychrome_sprites {
        let b = placed(sprite.bounds, sprite.transformation).intersect(&sprite.content_mask.bounds);
        if b.size.width.0 > 0. && b.size.height.0 > 0. {
            let logical = Bounds::new(
                point(px(b.origin.x.0 / scale), px(b.origin.y.0 / scale)),
                size(px(b.size.width.0 / scale), px(b.size.height.0 / scale)),
            );
            out.push((logical, gpui::hsla(-2., 0., 0., 1.), group));
        }
    }
}
