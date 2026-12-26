//! KaminIDE patch: the groups a partial redraw needs.

use super::{FULL, KIND_SHIFT, entry_area};
use crate::scene::Scene;

impl Scene {
    /// KaminIDE patch: the groups whose image a frame drawn only within
    /// `rects` (x, y, width, height) needs: the group's mark meets one of
    /// them, or the group is nested in a needed one.
    #[doc(hidden)]
    pub fn groups_needed(&self, rects: &[[u32; 4]]) -> Vec<bool> {
        let mut needed = vec![false; self.groups.len()];
        let rects: Vec<[f32; 4]> = rects
            .iter()
            .map(|r| [r[0], r[1], r[0] + r[2], r[1] + r[3]].map(|v| v as f32))
            .collect();
        for (i, s) in self.surfaces.iter().enumerate() {
            if s.group == 0 {
                continue;
            }
            let entry = (7 << KIND_SHIFT) | i as u32;
            let a = entry_area(self, entry).unwrap_or(FULL);
            let hit = a.iter().any(|v| v.is_nan())
                || rects
                    .iter()
                    .any(|r| a[0] < r[2] && a[2] > r[0] && a[1] < r[3] && a[3] > r[1]);
            if hit && let Some(n) = needed.get_mut(s.group as usize - 1) {
                *n = true;
            }
        }
        // An enclosing group stands after the nested one in the list.
        for g in (0..self.groups.len()).rev() {
            if !needed[g] {
                continue;
            }
            for s in &self.groups[g].scene.surfaces {
                if s.group > 0
                    && let Some(n) = needed.get_mut(s.group as usize - 1)
                {
                    *n = true;
                }
            }
        }
        needed
    }
}
