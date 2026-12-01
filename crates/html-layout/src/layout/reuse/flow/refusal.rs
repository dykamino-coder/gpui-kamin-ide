//! Why a built block of the root flow is not wrapped for recording: the
//! `why` journal counts these by name (`ReuseStats::refused`), so a frame
//! that builds the flow tells which condition keeps its blocks from replay.

use super::super::stats::refusal;
use super::{FlowCx, Mark};
use crate::dom::Element;
use gpui::AnyElement;

impl FlowCx {
    /// The build of child `e` from `mark` to `now` made other than exactly
    /// one element with no effect outside it: the first condition it failed.
    pub(super) fn not_single(
        &self,
        e: &Element,
        mark: &Mark,
        now: &Mark,
        out: &[AnyElement],
    ) -> Option<usize> {
        Some(match () {
            _ if self.floats.get() => const { refusal("refused_floats") },
            _ if e.node_id == 0 => const { refusal("refused_anonymous") },
            _ if now.out != mark.out + 1 => const { refusal("refused_not_single") },
            _ if now.outlines != mark.outlines => const { refusal("refused_outlines") },
            _ if now.coordinates != mark.coordinates => const { refusal("refused_coordinates") },
            _ if now.late != mark.late => const { refusal("refused_late_positioned") },
            _ if now.queued != mark.queued => const { refusal("refused_queued_positioned") },
            _ if out.last().is_none_or(|el| el.paint_metadata().is_some()) => {
                const { refusal("refused_paint_metadata") }
            }
            _ => return None,
        })
    }

    /// The counter origin of a skip record of child `e`, or why it gets
    /// none: the flow is not settled, its edge is read, or its subtree is
    /// not inert (`plain::reason::skip_check`).
    pub(super) fn skip_check(
        &self,
        e: &Element,
        edge: bool,
        opts: &crate::layout::options::RenderOpts,
    ) -> Result<super::super::plain::CounterOrigin, usize> {
        if !(self.settled || self.resized) {
            return Err(const { refusal("refused_unsettled") });
        }
        if edge && !self.edges {
            return Err(const { refusal("refused_edge") });
        }
        super::super::plain::reason::skip_check(e, opts.cx.vcx())
    }

    /// A built block is not wrapped for recording, for refusal `why`.
    pub(super) fn refuse(&self, why: usize) {
        let stats = &self.reuse.store.stats;
        let mut s = stats.get();
        s.refused[why] += 1;
        stats.set(s);
    }
}
