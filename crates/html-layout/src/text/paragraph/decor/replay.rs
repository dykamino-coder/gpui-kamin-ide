//! The decoration runs of a paragraph's last paint painted again
//! (`decor::host`): which runs a changed decoration reaches and their paint.
use super::host::LinePaint;
use super::*;
use crate::text::paragraph::prepared::paint_runs::PaintRuns;
use gpui::{App, HostRun, Window};
use std::ops::Range;

impl Paragraph {
    /// Whether run `key` of this paragraph's last paint is painted again by
    /// `repaint_decor`: a run of that paint, without a selection.
    pub(crate) fn decor_run_known(&self, key: &HostRun) -> bool {
        self.places().is_some_and(|p| {
            key[2] == p.number.get()
                && !p.selected.get()
                && (key[0] as usize) < p.lines.borrow().len()
        })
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

    /// Paint the decorations of run `key` again, as the paint of its line
    /// placed them (`decor_run_known`).
    pub(crate) fn repaint_decor(&self, key: HostRun, window: &mut Window, cx: &mut App) {
        let Some(places) = self.places() else {
            return;
        };
        let Some(line) = places.lines.borrow().get(key[0] as usize).cloned() else {
            return;
        };
        places.only.set(Some((key[0], key[1])));
        places.at.set((key[0], 0));
        match line {
            LinePaint::Flat { range, at, suffix } => {
                let runs = PaintRuns::borrowed(&self.runs, &self.prepared().run_ends);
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
        places.only.set(None);
    }
}
