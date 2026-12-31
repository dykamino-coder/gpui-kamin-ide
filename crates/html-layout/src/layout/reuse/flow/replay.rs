//! Повтор ребёнка корневого потока с его поддеревом раскладки (`replay`):
//! поиск записи перед сборкой и обёртка записи после неё.

use super::super::replay::{PendingReplay, Replay, ReplayRecorder, ReplaySlot};
use super::{Counters, FlowCx, Mark};
use crate::dom::Element;
use crate::hooks::IntoHooked;
use crate::layout::options::RenderOpts;
use crate::paint::coordinator::PaintKey;
use gpui::AnyElement;
use std::rc::Rc;

impl FlowCx {
    /// The replay of the child `e` on the screen when its record fits (`replay`).
    /// A block refused by this frame's check of stand-ins is built: its record
    /// would not fit at the same new place again. A second build of the frame
    /// (`FlowReuse::again`) does not replay: it runs in the same pass of the layout
    /// tree, where the first took the subtrees of the records already, and taken
    /// nodes give no subtree (`Window::request_retained_layout`). A block
    /// with a stack level of its own is replayed in the wrapper of that level
    /// at its place in this tree (`held`): the level comes from its style and
    /// its parent's, which the record compares.
    pub fn replay(&self, e: &Element, opts: &RenderOpts) -> Option<AnyElement> {
        let store = &self.reuse.store;
        if !self.reuse.allow
            || self.reuse.again
            || e.node_id == 0
            || self.floats.get()
            || store.banned(e.node_id)
            || store.refused(e.node_id)
        {
            return None;
        }
        let record = store.replays.borrow().get(&e.node_id).cloned();
        opts.cx.stand_before(e);
        let start = Counters::read(&opts.cx);
        let Some(record) =
            record.filter(|r| r.fits(&self.key, start, e) && r.hovers_hold(&self.reuse.hover))
        else {
            return self.far(e, opts);
        };
        let order = opts.cx.paint_order(e);
        start.advanced(record.start, record.end).write(&opts.cx);
        let mut next = self.reuse.next_replays.take();
        next.insert(e.node_id, record.clone());
        self.reuse.next_replays.replace(next);
        let paint_last = record.paint_last;
        let slot = Rc::new(ReplaySlot::new(record));
        super::super::push_cell(&self.reuse.replay_slots, slot.clone());
        let replay = Replay::new(slot).hooked();
        Some(match paint_last {
            Some(key) => super::held::paint_last(replay, PaintKey { order, ..key }),
            None => replay,
        })
    }

    /// Обернуть собранный элемент ребёнка `e` записью повтора, если её
    /// стоит делать (`Mark::widths`) и поддерево повторяемо.
    pub(super) fn record_replay(
        &self,
        e: &Element,
        mark: Mark,
        end: Counters,
        opts: &RenderOpts,
        out: &mut Vec<AnyElement>,
    ) {
        let Some(widths) = mark.widths.filter(|_| mark.replay) else {
            return;
        };
        if self.reuse.store.banned(e.node_id) || !super::super::plain::replayable(e, opts.cx.vcx())
        {
            return;
        }
        let Some(child) = out.pop() else { return };
        let pending = Rc::new(PendingReplay::new(
            Some(self.key.clone()),
            (mark.start, end),
            mark.skip_origin.map_or_else(
                || super::super::content::inert_tree(e, opts.cx.vcx()),
                |origin| origin == super::super::plain::CounterOrigin::Relative,
            ),
            widths,
            super::super::plain::fills_width(e),
            &self.reuse.ink,
            mark.paint_last,
        ));
        let source = self.reuse.shells.source(e);
        super::super::push(&self.reuse.pending_replays, (pending.clone(), source));
        out.push(ReplayRecorder::new(child, pending).hooked());
    }
}
