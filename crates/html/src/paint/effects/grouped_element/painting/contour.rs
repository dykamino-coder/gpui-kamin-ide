//! Обрезка группы внешним контуром `corner-shape` (css-borders-4
//! §corner-shape-rendering: фон и содержимое режет внешний контур). Контур
//! строит `paint::background::contour_outline`; здесь он становится либо
//! многоугольником шейдера (до восьми вершин, как `clip-path: polygon()`),
//! либо растром покрытия контура tiny-skia.

use crate::paint::effects::grouped_element::Grouped;
use crate::svg::path_commands::Geometry;
use crate::svg::path_scene::{FillRule, Scene, coverage};
use gpui::{Bounds, Pixels, Point, point, px};

/// What `outer` gives: the clip polygon, the replacing mask, whether the
/// own mask stays, the polyline for pointer hits.
pub(super) type Outer = (Vec<Point<Pixels>>, Option<Scene>, bool, Vec<Point<Pixels>>);

/// The clip polygon, the mask replacing the group's own, whether the
/// group's own mask stays and, when a raster cuts the contour, its polyline
/// for pointer hits (`Window::with_hit_polygon`). An explicit
/// `clip-path: polygon()` is kept as it is.
pub(super) fn outer(
    group: &Grouped,
    shape_box: Bounds<Pixels>,
    polygon: Vec<Point<Pixels>>,
) -> Outer {
    if !polygon.is_empty() {
        return (polygon, None, true, Vec::new());
    }
    let Some(spec) = group
        .mask
        .as_ref()
        .and_then(|m| m.geometry())
        .and_then(|m| m.strip_prefix("shape:rrect("))
        .and_then(|s| s.strip_suffix(')'))
    else {
        return (polygon, None, true, Vec::new());
    };
    let (bw, bh) = (
        f32::from(shape_box.size.width),
        f32::from(shape_box.size.height),
    );
    let path = match group.corner_clip.as_ref() {
        Some(clip) => crate::paint::background::contour_offset(spec, bw, bh, clip.insets),
        None => crate::paint::background::contour_outline(spec, bw, bh),
    };
    let Some(path) = path else {
        return (polygon, None, true, Vec::new());
    };
    match path.polygon() {
        Some(p) if (3..=8).contains(&p.len()) => {
            let o = shape_box.origin;
            let pts = p
                .iter()
                .map(|&(x, y)| point(o.x + px(x), o.y + px(y)))
                .collect();
            (pts, None, false, Vec::new())
        }
        _ => {
            let o = shape_box.origin;
            let hits = flattened(&path, 8)
                .into_iter()
                .map(|(x, y)| point(o.x + px(x), o.y + px(y)))
                .collect();
            let mut d = Geometry::default();
            let (dx, dy) = group.corner_clip.as_ref().map_or((0.0, 0.0), |clip| {
                let [t, _, _, l] = clip.insets;
                ((-l).max(0.0) + 1.0, (-t).max(0.0) + 1.0)
            });
            path.commands(&mut d, dx, dy);
            let mask_box = crate::paint::effects::corner_clip::mask_box(group, shape_box);
            let scene = Some(coverage(
                f32::from(mask_box.size.width),
                f32::from(mask_box.size.height),
                d.finish(),
                FillRule::NonZero,
            ));
            (Vec::new(), scene, false, hits)
        }
    }
}

/// `path` as a polygon, each curve cut into `steps` chords: the region
/// pointer hits test (a chord lies within a pixel of its curve for corners
/// of a page's size).
fn flattened(path: &crate::paint::background::contour::Path, steps: usize) -> Vec<(f32, f32)> {
    use crate::paint::background::contour::Seg;
    let mut out = vec![path.start];
    for s in &path.segs {
        let at = *out.last().unwrap_or(&path.start);
        match *s {
            Seg::Line(p) => out.push(p),
            Seg::Cubic(a, b, c) => out.extend((1..=steps).map(|i| {
                let t = i as f32 / steps as f32;
                let u = 1.0 - t;
                let w = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
                (
                    w[0] * at.0 + w[1] * a.0 + w[2] * b.0 + w[3] * c.0,
                    w[0] * at.1 + w[1] * a.1 + w[2] * b.1 + w[3] * c.1,
                )
            })),
        }
    }
    out
}
