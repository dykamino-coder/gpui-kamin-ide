//! Nested painters share commands, but replacing one makes the other's inputs stale.

use super::super::{RunPainter, SceneLayer};

impl SceneLayer {
    pub(super) fn move_run_ranges(&mut self, at: usize, delta: i64) {
        let run = &self.boxes[at];
        let (ops, group, painter) = (run.ops.clone(), run.group, run.env.painter);
        let shift = |n: u32| (n as i64 + delta) as u32;
        // Runs close in paint order: an inner band closes before its host.
        // Empty runs on a boundary are ambiguous; invalidate only the
        // compatible parent/child painter, never an adjacent box or host.
        for (i, other) in self.boxes.iter_mut().enumerate() {
            if i == at || other.group != group {
                continue;
            }
            let parent = i > at
                && matches!(
                    (painter, other.env.painter),
                    (RunPainter::Band(_), RunPainter::Host(_))
                )
                && other.ops.start <= ops.start
                && other.ops.end >= ops.end;
            let child = i < at
                && matches!(
                    (painter, other.env.painter),
                    (RunPainter::Host(_), RunPainter::Band(_))
                )
                && other.ops.start >= ops.start
                && other.ops.end <= ops.end;
            if parent {
                other.ops.end = shift(other.ops.end);
                other.replaceable = false;
            } else if child {
                other.ops = ops.start..ops.start;
                other.replaceable = false;
            } else if other.ops.start >= ops.end && (other.ops.start > ops.start || i > at) {
                other.ops = shift(other.ops.start)..shift(other.ops.end);
            }
        }
    }
}
