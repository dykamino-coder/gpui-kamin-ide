//! KaminIDE patch: the damage of a frame made of the drawn one by moving its
//! live groups (`Window::refresh_live`): moving quads and composition groups
//! with a live effect. Nothing else of it changed, so the frame is compared
//! with itself: only the groups whose sample changed count, each under its
//! place before and after. The image of a group that only composites otherwise
//! is the one the renderer holds.

use super::{Area, DamageIndex, FULL, KIND_SHIFT, SceneDamage, entry_area};
use crate::{Bounds, Hsla, Scene, ScaledPixels};

/// What a live group showed before it was sampled again.
pub(crate) struct LiveMark {
    group: usize,
    shows: Shows,
    /// Where it can write, with the group it is drawn into.
    area: Area,
}

/// Everything a sample writes into a group and its label.
#[derive(PartialEq)]
enum Shows {
    Quad(Option<(Bounds<ScaledPixels>, ScaledPixels, Hsla)>, u32),
    Group(Option<[u32; 9]>, u32, Option<Bounds<ScaledPixels>>),
}

impl Scene {
    /// The groups a frame of live changes samples; `None`: this scene does not
    /// take such a frame (it was not compared, a backdrop reads its pixels, or
    /// it holds layers whose writes are counted by whole frames).
    pub(crate) fn live_marks(&self) -> Option<Vec<LiveMark>> {
        let index = &self.book.index;
        if index.size.is_none() || index.id == 0 || index.backdrop || !self.book.layers.is_empty() {
            return None;
        }
        let live = |(_, g): &(usize, &super::PaintGroup)| g.live.is_some() || g.host_quad.is_some();
        Some(self.groups.iter().enumerate().filter(live).map(|(group, _)| self.live_mark(group)).collect())
    }

    fn live_mark(&self, group: usize) -> LiveMark {
        let g = &self.groups[group];
        let shows = match (&g.host_quad, &g.live) {
            (Some(quad), _) => Shows::Quad(quad.stands(), quad.alpha().to_bits()),
            (None, live) => {
                let label = self.surfaces.iter().find(|s| s.group as usize == group + 1);
                let opacity = live.as_ref().map_or(1., |l| l.opacity());
                Shows::Group(super::bits(g.projection), opacity.to_bits(), label.map(|s| s.bounds))
            }
        };
        let mut top = group;
        while let Some(outer) = self.outer_group(top) {
            top = outer;
        }
        let area = (self.surfaces.iter().enumerate())
            .filter(|(_, s)| s.group as usize == top + 1)
            .map(|(i, _)| entry_area(self, (7 << KIND_SHIFT) | i as u32).unwrap_or(FULL))
            .reduce(united);
        LiveMark { group, shows, area: area.unwrap_or([0.; 4]) }
    }

    /// The group `group` is composited into; `None`: the frame.
    fn outer_group(&self, group: usize) -> Option<usize> {
        // An enclosing group stands in the list after what it encloses.
        let holds = |g: &super::PaintGroup| g.scene.surfaces.iter().any(|s| s.group as usize == group + 1);
        self.groups.iter().enumerate().skip(group + 1).find(|(_, g)| holds(g)).map(|(at, _)| at)
    }

    /// The live groups were sampled again: this scene is now frame `id`, which
    /// differs from the frame it was under the groups that changed. Whether one did.
    pub(crate) fn note_live_frame(&mut self, before: Vec<LiveMark>, id: u64) -> bool {
        let mut damage = SceneDamage::Unchanged;
        let mut base: Vec<u32> = (1..=self.groups.len() as u32).collect();
        let (w, h) = self.book.index.size.unwrap_or_default();
        let mut changed = false;
        for old in before {
            let new = self.live_mark(old.group);
            if new.shows == old.shows {
                continue;
            }
            changed = true;
            damage = damage.union(within(united(old.area, new.area), w, h));
            // The quad is drawn anew, and every group it is drawn into; a
            // composite is no pixel of its own group's image.
            let mut drawn = if matches!(new.shows, Shows::Quad(..)) { Some(old.group) } else { self.outer_group(old.group) };
            while let Some(group) = drawn {
                base[group] = 0;
                drawn = self.outer_group(group);
            }
        }
        if changed {
            let index = &mut self.book.index;
            (index.base, index.id, index.damage) = (index.id, id, damage);
            index.group_base = base;
            (index.shift, index.shift_miss, index.shift_stats) = (None, None, None);
            index.moved_live = true;
        }
        changed
    }

    /// The next frame is compared with this one: its tiles say where the live
    /// groups are now.
    pub(crate) fn settle_live_index(&mut self) {
        let Some(size) = self.book.index.size.filter(|_| self.book.index.moved_live) else { return };
        let mut index: DamageIndex = std::mem::take(&mut self.book.index);
        index.build(self, size);
        index.moved_live = false;
        self.book.index = index;
    }
}

fn united(a: Area, b: Area) -> Area {
    [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]
}

fn within(a: Area, w: u32, h: u32) -> SceneDamage {
    if a.iter().any(|v| v.is_nan()) {
        return SceneDamage::Unknown;
    }
    let (x, y) = (a[0].floor().clamp(0., w as f32) as u32, a[1].floor().clamp(0., h as f32) as u32);
    let (x1, y1) = (a[2].ceil().clamp(0., w as f32) as u32, a[3].ceil().clamp(0., h as f32) as u32);
    if x1 <= x || y1 <= y {
        return SceneDamage::Unchanged;
    }
    SceneDamage::Rect { x, y, width: x1 - x, height: y1 - y }
}
