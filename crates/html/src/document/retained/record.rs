//! Запись кадра документа в состоянии элемента окна (`element::Retained`).

use super::window_key::WindowKey;
use super::{FrameKey, Slot};
use gpui::{AnyWindowHandle, RetainedPaint, RetainedPrepaint, Window};
use std::{cell::Cell, rc::Rc};

/// Inputs of the actual recording. The element state owns these inputs. The document
/// can inspect them between frames without keeping an evicted element state alive.
pub(super) struct Inputs {
    pub(super) key: FrameKey,
    window: AnyWindowHandle,
    serial: Cell<u64>,
    continuity: std::cell::RefCell<Option<gpui::RetainedContinuity>>,
    environment: WindowKey,
    pub(super) layout: gpui::RetainedLayoutInputs,
}

impl Inputs {
    pub(super) fn step_environment(&self, current: WindowKey) -> WindowKey {
        current.at_recorded_place(&self.environment)
    }

    pub(super) fn new(
        key: FrameKey,
        environment: WindowKey,
        window: &Window,
        layout: gpui::RetainedLayoutInputs,
    ) -> Rc<Self> {
        Rc::new(Self {
            key,
            window: window.window_handle(),
            serial: Cell::new(window.frame_serial()),
            continuity: Default::default(),
            environment,
            layout,
        })
    }

    pub(super) fn matches(&self, environment: &WindowKey, window: &Window) -> bool {
        let matches = self.window == window.window_handle()
            && window.retained_root_environment()
            && self.environment == *environment;
        if !matches {
            crate::why::note("frame_environment.inputs", || {
                format!(
                    "window_same={} serial={} -> {} root={} changed={:?} bounds_old={:?} bounds_new={:?}",
                    self.window == window.window_handle(),
                    self.serial.get(),
                    window.frame_serial(),
                    window.retained_root_environment(),
                    self.environment.changed(environment),
                    self.environment.bounds(),
                    environment.bounds()
                )
            });
        }
        matches
    }

    /// No hover style asked for a redraw since the recording (`WindowKey::same_hovers`).
    pub(super) fn same_hovers(&self, environment: &WindowKey) -> bool {
        self.environment.same_hovers(environment)
    }

    pub(super) fn replayed(&self, window: &Window) {
        self.serial.set(window.frame_serial());
    }

    fn previous(&self, window: &Window) -> bool {
        self.serial.get().checked_add(1) == Some(window.frame_serial())
            || self
                .continuity
                .borrow()
                .as_ref()
                .is_some_and(|proof| proof.is_previous(window))
    }
}

#[derive(Default)]
pub(super) struct Record {
    /// Layout identities belong to this embedding across document edits.
    pub(super) layout: Rc<gpui::RetainedLayoutTree>,
    /// One embedding snapshot per live element, preserved across DOM generations.
    pub(super) placement: Option<super::placement::Placement>,
    pub(super) inputs: Option<Rc<Inputs>>,
    pub(super) prepaint: RetainedPrepaint,
    pub(super) paint: RetainedPaint,
    pub(super) layered: Option<RetainedPaint>,
    /// Hover states actually painted by the last build. A copied scene may
    /// lack replaceable runs, and moving hitboxes need not notify a listener.
    pub(super) hovers: Box<[(gpui::HitboxId, bool)]>,
    /// Layer whose unchanged commands still occupy the nested block ranges.
    pub(super) layer: Option<(u64, u64)>,
    pub(super) root: bool,
    /// Window frame and document generation that own this element state.
    frame: Option<(u64, u64)>,
    painted: bool,
}

mod miss;
pub(crate) use miss::is_code as frame_miss_code;
mod replay;
pub(super) use miss::{FrameMiss, MISSES};
pub(super) use replay::Replay;

impl Record {
    pub(super) fn replay_paint(
        &mut self,
        window: &mut gpui::Window,
        store: &crate::layout::reuse::Store,
        same_prepaint: bool,
    ) {
        // A layer that kept composition groups is copied into each frame, not
        // drawn by one command: the copy comes from the layer as written since
        // (`gpui::Window::replay_retained_paint_with_layer`), not from the
        // rendered frame's stale one. A framed layer has no record of its own
        // (`Store::paint_layered`) and is copied all the same.
        let layer = store
            .scene_layer()
            .filter(|l| self.layered.is_some() || l.content().framed());
        let paint = match &layer {
            Some(layer) => window.replay_retained_paint_with_layer(&self.paint, layer),
            None => window.replay_retained_paint(&self.paint),
        };
        if same_prepaint
            && paint.preserves_window_slots(&self.paint)
            && self.layer.is_some()
            && self.layer == store.layer_version()
        {
            store.copied_layer_ranges();
        }
        self.paint = paint;
    }

    /// The rendering step and the actual draw enter the same generation.
    /// Only a painted predecessor in this window can supply replay ranges.
    pub(super) fn begin(&mut self, store: &crate::layout::reuse::Store, window: &Window) -> u64 {
        let serial = window.frame_serial();
        let epoch = store.epoch();
        if self.frame == Some((serial, epoch)) {
            return epoch;
        }
        let rebased = self.inputs.as_ref().is_some_and(|inputs| {
            inputs
                .continuity
                .borrow()
                .as_ref()
                .is_some_and(|proof| proof.restore(window, &mut self.prepaint, &mut self.paint))
        });
        if rebased {
            store.forget_replays();
        }
        let continued = !rebased
            && self.painted
            && self.frame.is_some_and(|(prior, generation)| {
                generation == epoch
                    && (prior.checked_add(1) == Some(serial)
                        || self
                            .inputs
                            .as_ref()
                            .is_some_and(|inputs| inputs.previous(window)))
            });
        let next = store.draw(continued);
        self.frame = Some((serial, next));
        self.painted = false;
        next
    }

    pub(super) fn painted(&mut self) {
        self.painted = true;
    }

    pub(super) fn track_continuity(&self, window: &mut Window) {
        if let Some(inputs) = &self.inputs {
            inputs
                .continuity
                .replace(Some(window.retain_continuity(&self.prepaint, &self.paint)));
        }
    }

    /// Publish the record for replay, or keep why it is not (`refusal`).
    #[track_caller]
    pub(super) fn publish(&self, slot: &Slot, refusal: Option<FrameMiss>) {
        let read = self
            .inputs
            .as_ref()
            .is_some_and(|inputs| !inputs.layout.scroll_unchanged());
        let refusal = refusal.or(read.then_some(FrameMiss::ScrollRead));
        if let Some(refusal) = refusal {
            // The next frame misses for this reason; the journal names it now, at the publish.
            // A scroll read names the scroller, what the layout read and what it is now.
            let change = self
                .inputs
                .as_ref()
                .filter(|_| refusal == FrameMiss::ScrollRead);
            let change = change.and_then(|inputs| inputs.layout.scroll_change());
            crate::why::note("frame_unpublished", || match change {
                Some(change) => format!("{}: {change}", refusal.code()),
                None => refusal.code().into(),
            });
        }
        let inputs = self
            .inputs
            .as_ref()
            .filter(|_| refusal.is_none())
            .map(Rc::downgrade);
        slot.unsettled.set(refusal);
        slot.recorded.replace(inputs.unwrap_or_default());
    }
}

/// Both the rendering step and the element inspect the same recording.
impl Slot {
    pub(super) fn inputs(&self, key: Option<&FrameKey>) -> Result<Rc<Inputs>, FrameMiss> {
        let unpublished = || {
            self.unsettled
                .get()
                .unwrap_or(FrameMiss::Unpublished)
                .noted()
        };
        let inputs = self.recorded.borrow().upgrade().ok_or_else(unpublished)?;
        (Some(&inputs.key) == key)
            .then_some(inputs)
            .ok_or_else(|| FrameMiss::Key.noted())
    }

    /// Count a build of the frame record for `miss`.
    pub(super) fn missed(&self, miss: FrameMiss) {
        miss.count(&self.misses);
    }

    /// The build reasons counted since the last call (name, count), non-zero only.
    pub(super) fn take_misses(&self) -> Vec<(String, u64)> {
        let counts = self.misses.take();
        (0..MISSES)
            .filter(|&at| counts[at] > 0)
            .map(|at| (FrameMiss::name(at), counts[at]))
            .collect()
    }
}
