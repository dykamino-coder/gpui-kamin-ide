//! KaminIDE patch: the scroll marks of a box run painted again in a scene
//! layer (`SceneLayer::replace_box`).
//!
//! A run painted under a scroll node holds marked commands: a scrolled
//! replay moves each by its node's shift and draws it with (own + shift) ∩
//! the node's new clip. The run painted again is marked under the same node
//! with the clip chain its recording drew with (`ScrollBook::rerecord`), so
//! the new commands are clipped, ordered and moved as a fresh paint under
//! the node would be, and their marks take the old ones' place: every mark
//! keeps naming the command it was made for, before and after the run.
//! Blink repaints a client's display items under the same property tree
//! state (its scroll translation); this is that state for the run.

use super::*;

impl Scene {
    /// Whether `new`, the run `run` of this scene painted again with
    /// `node` as its recording's node (`BoxEnv::scroll`), keeps the marks a
    /// fresh paint gives it: every command of both runs marked under that
    /// node, or none of either when it painted under none. A run whose
    /// commands were marked otherwise (a paint record's run, marked where
    /// it landed), a new command its node could not keep or move (dormant,
    /// lost, or drawn through a matrix without its pivot) is refused: the
    /// host paints the layer again.
    pub(crate) fn run_marks_match(&self, run: &Range<usize>, new: &Scene, node: Option<ScrollNodeId>) -> bool {
        let old = self.scroll.within(run);
        let all = |marks: &[ScrollMark], len: usize| match node {
            Some(node) => marks.len() == len && marks.iter().all(|mark| mark.node == node),
            None => marks.is_empty(),
        };
        let kept = !new.scroll.lost && !new.scroll.unpivoted;
        kept && all(old, run.len()) && all(&new.scroll.marks, new.paint_operations.len())
    }

    /// After the commands `run` were replaced by `len` new ones: drop the
    /// marks and pivots of the old commands, mark the new ones with `new`
    /// (their marks, by index in the new run) and move those after the run
    /// by the change in length.
    pub(crate) fn splice_run_marks(&mut self, run: Range<usize>, new: Vec<ScrollMark>, len: usize) {
        let moved = |op: u32| (op as usize + len - run.len()) as u32;
        let book = &mut self.scroll;
        let from = book.marks.partition_point(|mark| (mark.op as usize) < run.start);
        let to = book.marks.partition_point(|mark| (mark.op as usize) < run.end);
        let after: Vec<ScrollMark> = book.marks.drain(from..).skip(to - from).collect();
        let landed = new.into_iter().map(|mark| ScrollMark { op: mark.op + run.start as u32, ..mark });
        book.marks.extend(landed.chain(after.into_iter().map(|mark| ScrollMark { op: moved(mark.op), ..mark })));
        book.pivots.retain(|(op, _)| !run.contains(&(*op as usize)));
        for (op, _) in &mut book.pivots {
            if *op as usize >= run.end {
                *op = moved(*op);
            }
        }
    }

    /// The pivot the marks of `run` keep: the flat transform its recording
    /// drew through, which the run painted again draws through too.
    pub(crate) fn run_pivot(&self, run: &Range<usize>) -> Option<std::rc::Rc<TransformPivot>> {
        self.scroll.within(run).iter().find_map(|mark| mark.pivot.clone())
    }
}
