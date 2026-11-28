//! A far child of the root flow laid out from its kept layout subtree
//! (`far`): the record lookup before a build and the wrapper after it.

use super::super::far::{Far, FarRecorder, FarSlot, PendingFar};
use super::super::recorder::Recorder;
use super::{Counters, FlowCx, Mark};
use crate::dom::Element;
use crate::hooks::IntoHooked;
use crate::layout::options::RenderOpts;
use gpui::AnyElement;
use std::rc::Rc;

impl FlowCx {
    /// Stand-in of child `e` laid out from its far record, if it fits. The
    /// caller (`replay`) has checked what a subtree claim needs: no repeated
    /// build of the frame, no float before, no ban or refusal.
    pub(super) fn far(&self, e: &Element, opts: &RenderOpts) -> Option<AnyElement> {
        // After floats the frame check places the block below their horizons
        // (`far::edge`); a blind build or a clearance claims nothing.
        if self.reuse.horizons.blind() || self.floats.get() && super::mark::clears(e) {
            return None;
        }
        let start = Counters::read(&opts.cx);
        let horizons = self.reuse.horizons.count();
        let slot = self.reuse.with_far_record(e.node_id, |at, record| {
            if !record.fits(start, e, &self.key) {
                return None;
            }
            record.end.write(&opts.cx);
            record.claim();
            Some(Rc::new(FarSlot::new(at, record, !self.settled, horizons)))
        })??;
        self.reuse.with_far(|far| {
            far.claimed += 1;
            far.slots.push(slot.clone());
        });
        crate::work::add!(FarClaimed, 1);
        Some(Far::new(slot).hooked())
    }

    /// Wrap the built element of child `e` once: for a far record when its
    /// subtree may be claimed whole at another width (`far::far_replayable`),
    /// with its skip record `skip` (`record_skip`) if any; for the skip
    /// record alone otherwise.
    pub(super) fn record_far(
        &self,
        e: &Element,
        mark: &Mark,
        end: Counters,
        skip: Option<usize>,
        out: &mut Vec<AnyElement>,
    ) {
        // A build that read an outside width gives no far record. Widths are
        // read during the build only, so the flag is final here.
        let far = mark.far && mark.shared_widths && !self.reuse.far_widths.get();
        if !far && skip.is_none() {
            return;
        }
        let Some(child) = out.pop() else { return };
        let wrap = match (far, skip) {
            (true, _) => {
                let pending = PendingFar::new(self.key.clone(), mark.start, end, mark.horizons);
                let source = self.reuse.shells.source(e);
                self.reuse.add_far_recorder();
                FarRecorder::new(child, self.reuse.clone(), (pending, source), skip).hooked()
            }
            (false, Some(at)) => Recorder::new(child, (self.reuse.clone(), at)).hooked(),
            (false, None) => child,
        };
        out.push(wrap);
    }
}
