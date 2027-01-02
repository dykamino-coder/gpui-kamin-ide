//! KaminIDE patch: changed pixels as a few disjoint rectangles.
//!
//! One rectangle around two small edits at opposite ends of a window is the
//! window. A set keeps them apart, from the write into a retained layer to the
//! copy into a back buffer. Every rectangle costs the renderer a clear, a copy
//! and a pass over the paths and group composites that reach it, so a narrow gap
//! is filled, and a set holds at most `DAMAGE_RECTS`: past that it fills wider ones.
//!
//! Rectangles that cross are not united: the strips along the edges of panels
//! that move cross all over a window, and around two of them is the window.
//! The new one is cut by those it meets instead.

use super::{DAMAGE_TILE, SceneDamage};
use crate::{Bounds, ScaledPixels, point, size};
use smallvec::{SmallVec, smallvec};

/// The most rectangles a set holds.
/// The panel fixtures need up to 34. At 32, rebuilding the set adds
/// 15-16k pixels on thin edges. At 40 and 64 the results are identical.
pub const DAMAGE_RECTS: usize = 40;

/// The pixels a union may add, as the distance of one tile it may bridge:
/// both double each time a set has too many rectangles.
const WASTE: f64 = 1024.0;

/// So many doublings reach over any target.
const COARSEST: u8 = 32;

/// Beyond any target, exact as `f32`: where a side that is not a number goes.
const FAR: f32 = 16_777_216.0;

/// Disjoint rectangles `x0, y0, x1, y1`; empty: nothing changed.
#[derive(Clone, Debug, Default, PartialEq)]
#[doc(hidden)]
pub struct RectSet {
    rects: SmallVec<[[f32; 4]; 2]>,
    /// How many times the gaps to fill have doubled.
    coarse: u8,
}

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
    let both = [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ];
    let twice = if overlap(a, b) { area(&both) } else { 0.0 };
    area(&union(a, b)) - area(a) - area(b) + twice
}

fn holds(a: &[f32; 4], b: &[f32; 4]) -> bool {
    a[0] <= b[0] && a[1] <= b[1] && a[2] >= b[2] && a[3] >= b[3]
}

/// `a` without `b`, which it meets: above, below, left and right of it.
fn minus(a: &[f32; 4], b: &[f32; 4]) -> impl Iterator<Item = [f32; 4]> + use<> {
    let (y0, y1) = (a[1].max(b[1]), a[3].min(b[3]));
    [
        [a[0], a[1], a[2], y0],
        [a[0], y1, a[2], a[3]],
        [a[0], y0, b[0], y1],
        [b[2], y0, a[2], y1],
    ]
    .into_iter()
    .filter(|p| p[0] < p[2] && p[1] < p[3])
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
        // KaminIDE patch: the common one or two edits fit inline. Keep the
        // original one-tile gap budget here, without building a split list.
        match self.rects.as_mut_slice() {
            [] => {
                self.rects.push(r);
                return;
            }
            [o] => {
                let tile = DAMAGE_TILE as f32;
                let small = |a: &[f32; 4]| a[2] - a[0] <= tile && a[3] - a[1] <= tile;
                let pair = small(o) && small(&r);
                if !overlap(o, &r) {
                    let budget = if pair {
                        f64::from(DAMAGE_TILE * DAMAGE_TILE)
                    } else {
                        WASTE
                    };
                    if (o[0] - r[2]).max(r[0] - o[2]) <= tile
                        && (o[1] - r[3]).max(r[1] - o[3]) <= tile
                        && area(&union(o, &r)) - area(o) - area(&r) <= budget
                    {
                        *o = union(o, &r);
                    } else {
                        self.rects.push(r);
                    }
                    return;
                }
                if pair {
                    *o = union(o, &r);
                    return;
                }
            }
            _ => {}
        }
        self.put(r);
        while self.rects.len() > DAMAGE_RECTS {
            self.coarse += 1;
            let all = std::mem::take(&mut self.rects);
            if self.coarse > COARSEST {
                self.rects
                    .extend(all.into_iter().reduce(|a, b| union(&a, &b)));
            } else {
                all.into_iter().for_each(|r| self.put(r));
            }
        }
    }

    /// Put `r` in: united with what it nearly meets, without what is there.
    fn put(&mut self, r: [f32; 4]) {
        let mut parts: SmallVec<[[f32; 4]; 8]> = smallvec![r];
        'part: while let Some(mut r) = parts.pop() {
            let mut at = 0;
            while let Some(&o) = self.rects.get(at) {
                if holds(&o, &r) {
                    continue 'part;
                }
                if self.near(&o, &r) && self.unite(&union(&o, &r)) {
                    (r, at) = (union(&o, &r), 0);
                } else if overlap(&o, &r) {
                    parts.extend(minus(&r, &o));
                    continue 'part;
                } else {
                    at += 1;
                }
            }
            self.rects.push(r);
        }
    }

    /// Whether to fill the gap between the two.
    fn near(&self, a: &[f32; 4], b: &[f32; 4]) -> bool {
        let wide = f64::from(1u32 << self.coarse.min(31));
        let distance = (a[0] - b[2])
            .max(b[0] - a[2])
            .max((a[1] - b[3]).max(b[1] - a[3]));
        f64::from(distance) <= f64::from(DAMAGE_TILE) * wide && gap(a, b) <= WASTE * wide
    }

    /// Take out all that `whole` holds, unless it cuts another rectangle.
    fn unite(&mut self, whole: &[f32; 4]) -> bool {
        let free = self
            .rects
            .iter()
            .all(|r| holds(whole, r) || !overlap(whole, r));
        if free {
            self.rects.retain(|r| !holds(whole, r));
        }
        free
    }

    /// Add a rectangle written into a scene.
    pub fn add_bounds(&mut self, b: Bounds<ScaledPixels>) {
        let (o, s) = (b.origin, b.size);
        self.add([o.x.0, o.y.0, o.x.0 + s.width.0, o.y.0 + s.height.0]);
    }

    /// Add every rectangle of `other`.
    pub fn extend(&mut self, other: &RectSet) {
        for &r in &other.rects {
            self.add(r);
        }
    }

    /// Whether nothing changed.
    pub fn is_empty(&self) -> bool {
        self.rects.is_empty()
    }

    /// The rectangles, `x0, y0, x1, y1`.
    pub fn iter(&self) -> impl Iterator<Item = &[f32; 4]> {
        self.rects.iter()
    }

    /// Pixels in the set.
    pub fn area(&self) -> f64 {
        self.rects.iter().map(area).sum()
    }

    /// KaminIDE patch: Use the same 85% threshold as Shift to replace
    /// multiple passes with a single full pass.
    pub fn nearly_full(&self, (w, h): (u32, u32)) -> bool {
        self.area() * 20. >= f64::from(w) * f64::from(h) * 17.
    }

    /// The rectangle around the whole set.
    pub fn bounds(&self) -> Option<Bounds<ScaledPixels>> {
        let r = self.rects.iter().copied().reduce(|a, b| union(&a, &b))?;
        Some(Bounds {
            origin: point(ScaledPixels(r[0]), ScaledPixels(r[1])),
            size: size(ScaledPixels(r[2] - r[0]), ScaledPixels(r[3] - r[1])),
        })
    }

    /// The set in whole pixels of a `w`x`h` target.
    pub fn within(&self, (w, h): (u32, u32)) -> RectSet {
        let mut out = RectSet::default();
        for r in &self.rects {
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
        self.rects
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
