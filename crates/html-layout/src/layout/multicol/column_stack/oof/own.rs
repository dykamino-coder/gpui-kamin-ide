//! The own records of the roots continued through the columns of one stack.

use crate::hooks::{BareRecords, SlotScopes};
use crate::layout::positioned::containing_block::metrics::layout::Native;
use gpui::{App, PaintRecord, PaintRecordError, PaintSegmentId, Window};
use std::cell::RefCell;
use std::rc::Rc;

/// The source of the continued roots, painted once a frame by whatever needs
/// its records first: the stack, or a box of a copy that its stacking context
/// paints before the stack (`coordinator::below`).
#[derive(Default)]
pub(crate) struct OwnRecords(RefCell<State>);

#[derive(Default)]
enum State {
    /// No root of this stack is continued.
    #[default]
    None,
    Source(Rc<Native>, SlotScopes),
    /// Records of columns without a copy of the ancestors, and the bare ones.
    Painted(Vec<(PaintSegmentId, PaintRecord)>, BareRecords),
    Failed,
}

impl OwnRecords {
    /// The source of this frame, before the copies prepaint.
    pub(crate) fn begin(&self, source: Option<(Rc<Native>, SlotScopes)>) {
        self.0.replace(match source {
            Some((native, slots)) => State::Source(native, slots),
            None => State::None,
        });
    }

    /// The plan has no geometry: nothing of the stack paints.
    pub(crate) fn fail(&self) {
        self.0.replace(State::Failed);
    }

    pub(crate) fn paint(&self, window: &mut Window, cx: &mut App) -> Result<(), PaintRecordError> {
        let (native, slots) = match &*self.0.borrow() {
            State::None | State::Painted(..) => return Ok(()),
            State::Failed => return Err(PaintRecordError::InvalidGeometry),
            State::Source(native, slots) => (native.clone(), slots.clone()),
        };
        // A failed record leaves no output of the stack, whoever asked first.
        self.0.replace(State::Failed);
        let (records, bare) = native.record(window, cx)?;
        let bare = bare.with_natives(slots.natives());
        self.0
            .replace(State::Painted(records.into_records(), bare));
        Ok(())
    }

    /// The records replayed by the slots of the copies.
    pub(crate) fn bare(&self) -> Option<BareRecords> {
        match &*self.0.borrow() {
            State::Painted(_, bare) => Some(bare.clone()),
            _ => None,
        }
    }

    /// The records of columns without a copy of the ancestors.
    pub(crate) fn orphans(&self) -> Vec<PaintRecord> {
        match &*self.0.borrow() {
            State::Painted(records, _) => records.iter().map(|(_, r)| r.clone()).collect(),
            _ => Vec::new(),
        }
    }
}
