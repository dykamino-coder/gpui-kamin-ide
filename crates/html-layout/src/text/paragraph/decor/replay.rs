//! The line runs of a paragraph's last paint painted again
//! (`decor::host`): which runs a changed decoration reaches and their paint.
use super::host::LinePaint;
use super::*;
use gpui::{App, HostRun, Window};
use std::ops::Range;

impl Paragraph {
    /// Whether run `key` of this paragraph's last paint is painted again by
    /// `repaint_decor`: a run of that paint, without a selection.
    pub(crate) fn decor_run_known(&self, key: &HostRun) -> bool {
        self.places().is_some_and(|p| {
            key[2] == p.number.get()
                && key[1] == 0
                && !p.selected.get()
                && (key[0] as usize) < p.lines.borrow().len()
        })
    }

    /// Reject partial line sets: missing copies would keep stale decorations.
    /// Repeated placements of the same line are allowed.
    pub(crate) fn decor_runs_complete(&self, keys: &[HostRun]) -> bool {
        let Some(places) = self.places() else {
            return false;
        };
        let mut seen = vec![false; places.lines.borrow().len()];
        for key in keys {
            if !self.decor_run_known(key) {
                return false;
            }
            seen[key[0] as usize] = true;
        }
        !seen.is_empty() && seen.into_iter().all(|present| present)
    }

    /// Whether run `key` lies on a line that holds bytes of `range`.
    pub(crate) fn decor_run_touches(&self, key: &HostRun, range: &Range<usize>) -> bool {
        self.places().is_some_and(|p| {
            p.lines.borrow().get(key[0] as usize).is_some_and(|line| {
                let r = match line {
                    LinePaint::Flat { range, .. } | LinePaint::Justified { range, .. } => range,
                };
                r.start < range.end && range.start < r.end.max(r.start + 1)
            })
        })
    }

    /// Paint run `key` again, in the original order of its entire line
    /// placed them (`decor_run_known`).
    pub(crate) fn repaint_decor(&self, key: HostRun, window: &mut Window, cx: &mut App) {
        let Some(places) = self.places() else {
            return;
        };
        let Some(line) = places.lines.borrow().get(key[0] as usize).cloned() else {
            return;
        };
        places.repainting.set(true);
        match line {
            LinePaint::Flat { range, at, suffix } => {
                let runs = self.selection_runs(None, window);
                self.paint_line(&range, &runs, at, &suffix, window, cx);
            }
            LinePaint::Justified {
                range,
                free,
                width,
                bounds,
                y,
                pad,
                dx,
            } => {
                let segs = self.measure(window);
                self.paint_justified(&range, &segs, free, width, bounds, y, pad, dx, window, cx);
            }
        }
        places.repainting.set(false);
    }
}

#[cfg(test)]
mod tests {
    use super::super::host::{DecorSource, PaintPlaces};
    use super::*;

    #[test]
    fn a_partial_generation_never_counts_as_all_painted_lines() {
        let mut p = Paragraph::new(
            "ab".into(),
            Vec::new(),
            px(16.),
            px(20.),
            Align::Left,
            Wrap::default(),
        );
        let paint = PaintPlaces::default();
        paint.number.set(7);
        paint
            .lines
            .borrow_mut()
            .extend((0..2).map(|i| LinePaint::Flat {
                range: i..i + 1,
                at: point(px(0.), px(0.)),
                suffix: String::new(),
            }));
        p.decor_host.source = Some(Box::new(DecorSource {
            pieces: Vec::new(),
            styles: Vec::new(),
            base: Default::default(),
            owner: 1,
            paint,
        }));
        let a = [0, 0, 7, 0, 0, 0];
        let b = [1, 0, 7, 0, 0, 0];
        assert!(!p.decor_runs_complete(&[]));
        assert!(!p.decor_runs_complete(&[a]));
        assert!(p.decor_runs_complete(&[a, b, a]));
        assert!(!p.decor_runs_complete(&[a, [1, 0, 6, 0, 0, 0]]));
        p.places().unwrap().selected.set(true);
        assert!(!p.decor_runs_complete(&[a, b]));
    }
}
