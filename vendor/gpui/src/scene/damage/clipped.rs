//! KaminIDE patch: равенство сплошных квадов по видимой части.
//!
//! Пиксели сплошной заливки без рамки, скругления и преобразования зависят
//! только от краёв, лежащих внутри маски. Маска отсекает по центру пикселя
//! (`SV_ClipDistance`, у CPU-растра — так же), а сглаживание края — полоса
//! `0.5 − sdf` шириной полпикселя (`antialias_threshold`): пиксель, задетый
//! маской, лежит до `ceil(M)` и покрыт целиком, если край квада не ближе
//! `ceil(M)`. Такой край ни одного пикселя под маской не меняет.
//! Поэтому фон холста шириной 801 и 800 px под маской кадра 800 px рисует
//! одно и то же, а точное сравнение значений видело в нём повреждение всего
//! кадра (effects-480 при смене ширины: 130 из 130 клеток, полный растр).
//! Так же, по видимой части, сравнивает слои Chromium (`DamageTracker`
//! объединяет видимые прямоугольники, а не исходные границы слоя).

use super::{Area, DAMAGE_TILE, KIND_SHIFT, entry_area};
use crate::scene::Scene;
use crate::{BackgroundTag, Bounds, Quad, ScaledPixels, TransformationMatrix};

#[cfg(test)]
mod tests;

/// Квады `a` и `b` (без `order`) рисуют под общей маской одни пиксели, хотя
/// их границы различаются.
pub(super) fn same_visible(a: &Quad, b: &Quad) -> bool {
    if !plain(a) || !plain(b) {
        return false;
    }
    let mut x = *a;
    x.order = b.order;
    x.bounds = b.bounds;
    if x != *b {
        return false;
    }
    let m = a.content_mask.bounds;
    let edges = |q: &Quad| {
        let o = q.bounds.origin;
        let s = q.bounds.size;
        [o.x.0, o.y.0, o.x.0 + s.width.0, o.y.0 + s.height.0]
    };
    let (ea, eb) = (edges(a), edges(b));
    let mask = [
        m.origin.x.0,
        m.origin.y.0,
        m.origin.x.0 + m.size.width.0,
        m.origin.y.0 + m.size.height.0,
    ];
    (0..4).all(|k| {
        let beyond = |v: f32| {
            if k < 2 {
                v <= mask[k].floor()
            } else {
                v >= mask[k].ceil()
            }
        };
        ea[k].to_bits() == eb[k].to_bits() || (beyond(ea[k]) && beyond(eb[k]))
    })
}

/// Сплошная заливка без рамки, скругления и преобразования.
pub(super) fn plain(q: &Quad) -> bool {
    let zero = |v: ScaledPixels| v.0 == 0.0;
    let w = q.border_widths;
    let r = q.corner_radii;
    q.background.tag == BackgroundTag::Solid
        && [w.top, w.right, w.bottom, w.left].into_iter().all(zero)
        && [r.top_left, r.top_right, r.bottom_right, r.bottom_left]
            .into_iter()
            .all(zero)
        && q.transformation == TransformationMatrix::unit()
        && [
            q.bounds.origin.x.0,
            q.bounds.origin.y.0,
            q.bounds.size.width.0,
            q.bounds.size.height.0,
        ]
        .into_iter()
        .all(f32::is_finite)
}

/// Where `x` of `new` and `y` of `old` draw otherwise inside the cell `t` of a
/// grid of `cols` columns, as the two areas that `Scene::damage_against` unites.
///
/// A mask only chooses pixels (by their centres); the pixel it lets through
/// does not depend on it. So two primitives alike but for their masks differ
/// only between the edges of these, and a cell that no moved edge crosses
/// keeps its pixels: the picture of the window cut for panels that move by a
/// pixel is the same picture inside of every panel. The same holds for the
/// edges of a plain fill. Anything else differs wherever it can be drawn.
pub(super) fn apart(
    new: &Scene,
    x: u32,
    old: &Scene,
    y: u32,
    t: usize,
    cols: usize,
) -> [Option<Area>; 2] {
    let tile = DAMAGE_TILE as f32;
    let at = [(t % cols) as f32 * tile, (t / cols) as f32 * tile];
    let cell = [at[0], at[1], at[0] + tile, at[1] + tile];
    let drawn = [entry_area(new, x), entry_area(old, y)];
    match (between_edges(new, x, old, y, &cell), drawn) {
        // A strip along an edge is no longer than the primitives.
        (Some(s), [Some(a), Some(b)]) => {
            let u = united(a, b);
            [Some([
                s[0].max(u[0]),
                s[1].max(u[1]),
                s[2].min(u[2]),
                s[3].min(u[3]),
            ]); 2]
        }
        _ => drawn,
    }
}

/// Whether the two draw the same inside the cell `t`, as far as `apart` tells.
pub(super) fn same_in_cell(
    new: &Scene,
    x: u32,
    old: &Scene,
    y: u32,
    t: usize,
    cols: usize,
) -> bool {
    matches!(apart(new, x, old, y, t, cols), [Some(a), _] if a[0] > a[2])
}

/// `None`: the primitives differ in more than edges. Nothing between the edges
/// inside `cell`: an area that holds no point.
fn between_edges(new: &Scene, x: u32, old: &Scene, y: u32, cell: &Area) -> Option<Area> {
    if x >> KIND_SHIFT != y >> KIND_SHIFT {
        return None;
    }
    let number = (1 << KIND_SHIFT) - 1;
    let (i, j) = ((x & number) as usize, (y & number) as usize);
    // A mask over a transformed primitive cuts its triangles anew, which may
    // move the pixels of its edges.
    macro_rules! sprites {
        ($list:ident) => {{
            let (a, b) = (&new.$list[i], &old.$list[j]);
            let mut alike = *a;
            (alike.order, alike.content_mask) = (b.order, b.content_mask);
            if alike != *b || a.transformation != TransformationMatrix::unit() {
                return None;
            }
            strips(&a.content_mask.bounds, &b.content_mask.bounds, cell, 0.0)
        }};
    }
    match x >> KIND_SHIFT {
        1 => {
            let (a, b) = (&new.quads[i], &old.quads[j]);
            if a.is_analytic_gradient()
                || b.is_analytic_gradient()
                || a.transformation != TransformationMatrix::unit()
            {
                return None;
            }
            let fills = plain(a) && plain(b);
            let mut alike = *a;
            (alike.order, alike.content_mask) = (b.order, b.content_mask);
            if fills {
                alike.bounds = b.bounds;
            }
            if alike != *b {
                return None;
            }
            let masks = strips(&a.content_mask.bounds, &b.content_mask.bounds, cell, 0.0)?;
            // The edge of a fill is smoothed over half a pixel on either side.
            Some(if fills {
                united(masks, strips(&a.bounds, &b.bounds, cell, 1.0)?)
            } else {
                masks
            })
        }
        4 => sprites!(monochrome_sprites),
        5 => sprites!(subpixel_sprites),
        6 => sprites!(polychrome_sprites),
        _ => None,
    }
}

const NOWHERE: Area = [
    f32::INFINITY,
    f32::INFINITY,
    f32::NEG_INFINITY,
    f32::NEG_INFINITY,
];

fn united(a: Area, b: Area) -> Area {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

/// What only one of `a` and `b` holds inside `cell`: a point of it lies
/// between the two places of some edge. Edges past the sides of the cell, which
/// are whole pixels, stand there as well as on them.
fn strips(
    a: &Bounds<ScaledPixels>,
    b: &Bounds<ScaledPixels>,
    cell: &Area,
    margin: f32,
) -> Option<Area> {
    let sides = |r: &Bounds<ScaledPixels>| {
        [
            r.origin.x.0,
            r.origin.y.0,
            r.origin.x.0 + r.size.width.0,
            r.origin.y.0 + r.size.height.0,
        ]
    };
    let (a, b) = (sides(a), sides(b));
    if a.iter().chain(&b).any(|v| v.is_nan()) {
        return None;
    }
    let mut out = NOWHERE;
    for side in 0..4 {
        let (lo, hi) = (side % 2, side % 2 + 2);
        let [v, w] = [a[side], b[side]].map(|v| v.clamp(cell[lo], cell[hi]));
        if v != w {
            let mut strip = *cell;
            (strip[lo], strip[hi]) = (v.min(w) - margin, v.max(w) + margin);
            out = united(out, strip);
        }
    }
    Some(out)
}
