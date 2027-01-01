//! KaminIDE patch: changed pixels as a few disjoint rectangles.
//!
//! One rectangle around two small edits at opposite ends of a window is the
//! window. A set keeps them apart, from the write into a retained layer to the
//! copy into a back buffer. Every rectangle costs the renderer a clear, a copy
//! and a pass over the paths and group composites that reach it, so a gap
//! within one tile in distance and area is filled, and a set holds at most `DAMAGE_RECTS`:
//! past that the pair whose union adds the fewest pixels is united.

use super::{DAMAGE_TILE, SceneDamage};
use crate::{Bounds, ScaledPixels, point, size};
use smallvec::SmallVec;

/// The most rectangles a set holds.
pub const DAMAGE_RECTS: usize = 8;

/// Beyond any target, exact as `f32`: where a side that is not a number goes.
const FAR: f32 = 16_777_216.0;

/// Disjoint rectangles `x0, y0, x1, y1`; empty: nothing changed.
#[derive(Clone, Debug, Default, PartialEq)]
#[doc(hidden)]
pub struct RectSet(SmallVec<[[f32; 4]; 2]>);

fn area(r: &[f32; 4]) -> f64 {
    f64::from(r[2] - r[0]) * f64::from(r[3] - r[1])
}

fn union(a: &[f32; 4], b: &[f32; 4]) -> [f32; 4] {
    [
        a[0].min(b[0]),
        a[1].min(b[1]),
        a[2].max(b[2]),
        a[3].max(b[3]),
    ]
}

/// Pixels the union of two rectangles adds to them.
fn gap(a: &[f32; 4], b: &[f32; 4]) -> f64 {
    area(&union(a, b)) - area(a) - area(b)
}

fn overlap(a: &[f32; 4], b: &[f32; 4]) -> bool {
    a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]
}

impl RectSet {
    /// Add the rectangle `x0, y0, x1, y1`. A side that is not a number leaves
    /// that side open: the change may be anywhere there.
    pub fn add(&mut self, [x0, y0, x1, y1]: [f32; 4]) {
        let side = |v: f32, open: f32| if v.is_nan() { open } else { v.clamp(-FAR, FAR) };
        let r = [side(x0, -FAR), side(y0, -FAR), side(x1, FAR), side(y1, FAR)];
        if r[0] >= r[2] || r[1] >= r[3] {
            return;
        }
        self.join(r);
        while self.0.len() > DAMAGE_RECTS {
            let mut best = (f64::INFINITY, 0, 1);
            for i in 0..self.0.len() {
                for j in i + 1..self.0.len() {
                    let cost = gap(&self.0[i], &self.0[j]);
                    if cost < best.0 {
                        best = (cost, i, j);
                    }
                }
            }
            let (_, i, j) = best;
            let b = self.0.swap_remove(j);
            let a = self.0.swap_remove(i);
            self.join(union(&a, &b));
        }
    }

    /// Put `r` in, united with every rectangle it overlaps or nearly meets.
    fn join(&mut self, mut r: [f32; 4]) {
        let small = f64::from(DAMAGE_TILE * DAMAGE_TILE);
        while let Some(at) = self.0.iter().position(|o| {
            overlap(o, &r) || {
                let distance = DAMAGE_TILE as f32;
                (o[0] - r[2]).max(r[0] - o[2]) <= distance
                    && (o[1] - r[3]).max(r[1] - o[3]) <= distance
                    && gap(o, &r) <= small
            }
        }) {
            let other = self.0.swap_remove(at);
            r = union(&other, &r);
        }
        self.0.push(r);
    }

    /// Add a rectangle written into a scene.
    pub fn add_bounds(&mut self, b: Bounds<ScaledPixels>) {
        let (o, s) = (b.origin, b.size);
        self.add([o.x.0, o.y.0, o.x.0 + s.width.0, o.y.0 + s.height.0]);
    }

    /// Add every rectangle of `other`.
    pub fn extend(&mut self, other: &RectSet) {
        for &r in &other.0 {
            self.add(r);
        }
    }

    /// Whether nothing changed.
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The rectangles, `x0, y0, x1, y1`.
    pub fn iter(&self) -> impl Iterator<Item = &[f32; 4]> {
        self.0.iter()
    }

    /// Pixels in the set.
    pub fn area(&self) -> f64 {
        self.0.iter().map(area).sum()
    }

    /// KaminIDE patch: Use the same 85% threshold as Shift to replace
    /// multiple passes with a single full pass.
    pub fn nearly_full(&self, (w, h): (u32, u32)) -> bool {
        self.area() * 20. >= f64::from(w) * f64::from(h) * 17.
    }

    /// The rectangle around the whole set.
    pub fn bounds(&self) -> Option<Bounds<ScaledPixels>> {
        let r = self.0.iter().copied().reduce(|a, b| union(&a, &b))?;
        Some(Bounds {
            origin: point(ScaledPixels(r[0]), ScaledPixels(r[1])),
            size: size(ScaledPixels(r[2] - r[0]), ScaledPixels(r[3] - r[1])),
        })
    }

    /// The set in whole pixels of a `w`x`h` target.
    pub fn within(&self, (w, h): (u32, u32)) -> RectSet {
        let mut out = RectSet::default();
        for r in &self.0 {
            out.add_within(*r, (w, h));
        }
        out
    }

    pub(super) fn add_within(&mut self, r: [f32; 4], (w, h): (u32, u32)) {
        self.add([
            r[0].floor().max(0.),
            r[1].floor().max(0.),
            r[2].ceil().min(w as f32),
            r[3].ceil().min(h as f32),
        ]);
    }

    /// Whole-pixel rectangles as `x, y, width, height`.
    pub fn pixels(&self) -> Vec<[u32; 4]> {
        let whole = |r: &[f32; 4]| r.map(|v| v.max(0.) as u32);
        self.0
            .iter()
            .map(whole)
            .map(|r| [r[0], r[1], r[2] - r[0], r[3] - r[1]])
            .collect()
    }

    /// The set of `rects` given as `x, y, width, height`.
    pub fn of_pixels(rects: impl IntoIterator<Item = [u32; 4]>) -> RectSet {
        let mut out = RectSet::default();
        for [x, y, w, h] in rects {
            out.add([x, y, x.saturating_add(w), y.saturating_add(h)].map(|v| v as f32));
        }
        out
    }

    /// The one rectangle a caller without sets reads.
    pub(super) fn envelope(&self) -> SceneDamage {
        match self.bounds() {
            None => SceneDamage::Unchanged,
            Some(b) => SceneDamage::Rect {
                x: b.origin.x.0 as u32,
                y: b.origin.y.0 as u32,
                width: b.size.width.0 as u32,
                height: b.size.height.0 as u32,
            },
        }
    }
}

/// Damage gathered over frames, for a target drawn less often than the scene.
#[derive(Clone, Debug, Default, PartialEq)]
#[doc(hidden)]
pub enum DamageRegion {
    /// The target holds no known frame.
    #[default]
    Unknown,
    /// The target differs only here.
    Known(RectSet),
}

impl DamageRegion {
    pub(super) fn envelope(&self) -> SceneDamage {
        match self {
            Self::Unknown => SceneDamage::Unknown,
            Self::Known(set) => set.envelope(),
        }
    }

    /// The target holds the frame.
    pub fn unchanged() -> Self {
        Self::Known(RectSet::default())
    }

    /// Whether the target holds the frame.
    pub fn is_unchanged(&self) -> bool {
        matches!(self, Self::Known(set) if set.is_empty())
    }

    /// Add what another frame changed.
    pub fn merge(&mut self, other: &DamageRegion) {
        match (&mut *self, other) {
            (Self::Known(set), Self::Known(more)) => set.extend(more),
            _ => *self = Self::Unknown,
        }
    }
}

impl From<SceneDamage> for DamageRegion {
    fn from(damage: SceneDamage) -> Self {
        match damage {
            SceneDamage::Unknown => Self::Unknown,
            SceneDamage::Unchanged => Self::unchanged(),
            SceneDamage::Rect {
                x,
                y,
                width,
                height,
            } => Self::Known(RectSet::of_pixels([[x, y, width, height]])),
        }
    }
}

#[cfg(test)]
mod tests;
