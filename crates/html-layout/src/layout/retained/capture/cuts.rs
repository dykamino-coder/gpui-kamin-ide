//! Fragmentainer slices come from the break plan, never from a paint clip.

use super::LayoutCapture;
use gpui::{Bounds, Pixels};

#[derive(Clone, Copy, Debug)]
pub(super) struct Cut {
    pub bounds: Bounds<Pixels>,
    pub vertical: bool,
}

impl LayoutCapture {
    /// Register a physical slice after the plan has chosen its final break offsets.
    pub(crate) fn fragmentainer(&self, path: Vec<u64>, bounds: Bounds<Pixels>, vertical: bool) {
        self.0
            .borrow_mut()
            .cuts
            .insert(path, Cut { bounds, vertical });
    }
}

pub(super) fn slice(
    mut bounds: Bounds<Pixels>,
    path: &[u64],
    cuts: &std::collections::HashMap<Vec<u64>, Cut>,
) -> Option<Bounds<Pixels>> {
    for end in (3..=path.len()).step_by(3) {
        let Some(cut) = cuts.get(&path[..end]) else {
            continue;
        };
        let size: &mut gpui::Size<Pixels> = &mut bounds.size;
        let (start, extent, low, high) = if cut.vertical {
            (
                &mut bounds.origin.x,
                &mut size.width,
                cut.bounds.left(),
                cut.bounds.right(),
            )
        } else {
            (
                &mut bounds.origin.y,
                &mut size.height,
                cut.bounds.top(),
                cut.bounds.bottom(),
            )
        };
        let finish = *start + *extent;
        if finish < low
            || *start > high
            || (*extent > gpui::px(0.) && (finish == low || *start == high))
        {
            return None;
        }
        *start = (*start).max(low);
        *extent = finish.min(high) - *start;
    }
    Some(bounds)
}
