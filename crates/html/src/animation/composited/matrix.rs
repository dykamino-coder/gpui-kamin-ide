//! Matrices of a composited effect in device pixels.

use gpui::{Bounds, ScaledPixels, TransformationMatrix, point};

/// The bounds of `b` mapped by `m`.
pub(super) fn image(m: TransformationMatrix, b: Bounds<ScaledPixels>) -> Bounds<ScaledPixels> {
    let (x0, y0) = (b.origin.x.0, b.origin.y.0);
    let (x1, y1) = (x0 + b.size.width.0, y0 + b.size.height.0);
    let [[a, c], [d, e]] = m.rotation_scale;
    let [tx, ty] = m.translation;
    let pts = [(x0, y0), (x1, y0), (x0, y1), (x1, y1)].map(|(x, y)| (a * x + c * y + tx, d * x + e * y + ty));
    let lo = pts.iter().fold((f32::MAX, f32::MAX), |l, p| (l.0.min(p.0), l.1.min(p.1)));
    let hi = pts.iter().fold((f32::MIN, f32::MIN), |h, p| (h.0.max(p.0), h.1.max(p.1)));
    if !(lo.0.is_finite() && lo.1.is_finite() && hi.0.is_finite() && hi.1.is_finite()) {
        return b;
    }
    Bounds::from_corners(point(ScaledPixels(lo.0), ScaledPixels(lo.1)), point(ScaledPixels(hi.0), ScaledPixels(hi.1)))
}

/// `m`, which acts in the space `outer` maps to the device, acting on the device:
/// `outer·m·outer⁻¹`; `m` itself when `outer` is the unit or singular.
pub(super) fn within(outer: TransformationMatrix, m: TransformationMatrix) -> TransformationMatrix {
    let [[a, b], [c, d]] = outer.rotation_scale;
    let det = a * d - b * c;
    if outer == TransformationMatrix::unit() || det.abs() < 1e-12 {
        return m;
    }
    let [tx, ty] = outer.translation;
    let (ia, ib, ic, id) = (d / det, -b / det, -c / det, a / det);
    let inverse = TransformationMatrix {
        rotation_scale: [[ia, ib], [ic, id]],
        translation: [-(ia * tx + ib * ty), -(ic * tx + id * ty)],
    };
    outer.compose(m).compose(inverse)
}
