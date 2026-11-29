//! The seat of a nested flow (`flow::claim`): a block built in a claimed
//! flow is offered to host a flow of its own children while it is built.

use super::super::plain::edges_free;
use super::super::{FlowKey, key::box_only};
use super::{FlowCx, Mark};
use crate::dom::Element;
use crate::layout::options::RenderOpts;
use std::rc::Rc;

/// A block offered to host a nested flow while it is built: its node, the
/// key of the flow it is built in, and its box.
pub(in crate::layout::reuse) struct Seat {
    pub(super) owner: u64,
    pub(super) outer: Rc<FlowKey>,
    pub(super) own: Element,
}

/// The seat a child build replaced, given back after the build.
pub(crate) struct Seated(Option<Option<Rc<Seat>>>);

/// The seat open in a build, and the nested flows the build claimed: only
/// their states stay for the next build (`Store::keep_nested`).
#[derive(Default)]
pub(in crate::layout::reuse) struct Seats {
    seat: std::cell::Cell<Option<Rc<Seat>>>,
    pub(in crate::layout::reuse) claimed: std::cell::RefCell<Vec<u64>>,
    /// The boxes of the claimed owners: the contents of their children are
    /// replayed by the children's records, not as contents (`content`).
    pub(in crate::layout::reuse) hosts: std::cell::RefCell<Vec<crate::dom::BoxId>>,
}

impl Seats {
    /// The seat offered to box `node`, taken by its flow.
    pub(super) fn take(&self, node: u64) -> Option<Rc<Seat>> {
        let seat = self.seat.take()?;
        if seat.owner == node {
            return Some(seat);
        }
        self.seat.set(Some(seat));
        None
    }
}

/// The state a flow keeps between builds, as the root flow keeps it in the
/// store's own fields (`Store::last`, `prev`, `settled`, `warm`).
#[derive(Default)]
pub(in crate::layout::reuse) struct FlowState {
    pub(in crate::layout::reuse) last: Option<Rc<FlowKey>>,
    pub(in crate::layout::reuse) prev: Option<Rc<FlowKey>>,
    pub(in crate::layout::reuse) settled: bool,
    pub(in crate::layout::reuse) warm: bool,
}

/// A record of the flow may stand in for the whole subtree of `e`: a skip
/// record (`plain::skip_origin`), a replay with its layout subtree
/// (`plain::replayable`) or a far record (`far::far_replayable`).
fn reusable_whole(e: &Element, vcx: crate::values::ValueCx<'_>) -> bool {
    super::super::plain::skip_origin(e, vcx).is_some()
        || super::super::plain::replayable(e, vcx)
        || super::super::far::far_replayable(e, vcx)
}

impl FlowCx {
    /// Offer child `e` to host a nested flow during its build: a block that
    /// no record of this flow can stand in for whole (`reusable_whole`), so
    /// every build builds it, and whose block children may be reused one by
    /// one instead. A host is recorded through its children (`Mark::hosted`).
    /// Its box lays out its children in a block flow with visible overflow
    /// and reads none of their lines (`edges_free`, the condition on
    /// `html`/`body` too), and no float before it can reach its children.
    pub(crate) fn seat(&self, e: &Element, opts: &RenderOpts) -> Seated {
        // In-flow block-level children are the ones a flow keeps records of.
        let blocks = e
            .children
            .iter()
            .any(crate::layout::box_kind::breaks_inline);
        if self.floats.get()
            || e.node_id == 0
            || !blocks
            || !edges_free(Some(e))
            || !super::super::plain::unlayered(e)
            || reusable_whole(e, opts.cx.vcx())
        {
            return Seated(None);
        }
        let seat = Rc::new(Seat {
            owner: e.node_id,
            outer: self.key.clone(),
            own: box_only(e),
        });
        Seated(Some(self.reuse.seats.seat.replace(Some(seat))))
    }

    /// The build of the child offered `seated` is over: whether its flow
    /// was claimed (`Mark::hosted`), then such a child is not recorded.
    pub(crate) fn unseat(&self, seated: Seated, mark: &mut Mark) {
        let Some(before) = seated.0 else { return };
        mark.hosted = self.reuse.seats.seat.replace(before).is_none();
    }
}
