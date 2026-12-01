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
    /// The flow keeps records of its children (FlowCx::records).
    pub(super) records: bool,
}

/// The seat a child build replaced, given back after the build.
pub struct Seated(Option<Option<Rc<Seat>>>);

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
    super::super::plain::reason::skip_check(e, vcx).is_ok()
        || super::super::plain::replayable(e, vcx)
        || super::super::far::far_replayable(e, vcx)
}

/// Box `e` holds the block flows of its children unchanged, though no record
/// of a child may stand in for it: a grid or flex container places its items
/// by its own algorithm from their sizes (css-grid-1 §11, css-flexbox-1 §9),
/// and a relatively positioned box or one with a `z-index` paints its
/// children in its own stacking context (CSS 2.1 §9.4.3, App. E) and shifts
/// them as a whole. A far block inside paints nothing, and a recorded one is
/// checked where it lands after layout (`FlowReuse::validate`), so the
/// flows below such a box keep records as root children do. A content clip
/// (replays lie under the clip of the frame root only), a float (its content
/// is laid out apart, `band_flow`), a transform, opacity or blending (paint
/// in another space or group), lines read through the box (first line and
/// letter, text-box trimming) keep the flows below it unreused.
fn passes_flows(e: &Element) -> bool {
    use crate::style::computed::{Display, Overflow, Position};
    let style = e.style.used();
    let b = &style.reset_box_layout;
    let visible = |o: Option<Overflow>| matches!(o, None | Some(Overflow::Visible));
    let p = &style.reset_positioned;
    e.first_line.is_none()
        && e.first_letter.is_none()
        && matches!(
            b.display,
            None | Some(Display::Block | Display::Grid | Display::Flex)
        )
        && visible(b.overflow_x)
        && visible(b.overflow_y)
        && !style.reset_text_box.text_box_trim_start
        && !style.reset_text_box.text_box_trim_end
        && matches!(
            p.position,
            None | Some(Position::Static | Position::Relative)
        )
        && b.float.is_none_or(|f| f == 0)
        && style.reset_transforms.transform.is_none()
        && style.reset_transforms.translate.is_none()
        && style.reset_effects.opacity.is_none_or(|o| o >= 1.0)
        && style.reset_effects.blend.is_none_or(|b| b == 0)
}

impl FlowCx {
    /// Offer child `e` to host a nested flow during its build. A host is
    /// recorded through its children (`Mark::hosted`), so it is a block that
    /// no record of this flow stands in for whole: one no record can
    /// (`reusable_whole`), one that painted across the whole screen interest
    /// (a page wrapper: no whole record of it outlives a scroll past the
    /// interest), or the host of a flow the last build claimed. A block flow
    /// with visible overflow whose box reads none of its children's lines
    /// (`edges_free`, the condition on `html`/`body` too) and has no layer
    /// keeps records of its children; a box that only holds flows below it
    /// (`passes_flows`) offers its children seats and records nothing. No
    /// float before `e` may reach its children.
    pub fn seat(&self, e: &Element, opts: &RenderOpts) -> Seated {
        // In-flow block-level children are the ones a flow keeps records of.
        let blocks = e
            .children
            .iter()
            .any(crate::layout::box_kind::breaks_inline);
        let records = edges_free(Some(e)) && super::super::plain::unlayered(e);
        let whole =
            || reusable_whole(e, opts.cx.vcx()) && !self.reuse.store.rebuilt_whole(e.node_id);
        if self.floats.get()
            || e.node_id == 0
            || !blocks
            || !(records || passes_flows(e))
            || self.records && whole()
        {
            return Seated(None);
        }
        let seat = Rc::new(Seat {
            owner: e.node_id,
            outer: self.key.clone(),
            own: box_only(e),
            records,
        });
        Seated(Some(self.reuse.seats.seat.replace(Some(seat))))
    }

    /// The build of the child offered `seated` is over: whether its flow
    /// was claimed (`Mark::hosted`), then such a child is not recorded.
    pub fn unseat(&self, seated: Seated, mark: &mut Mark) {
        let Some(before) = seated.0 else { return };
        mark.hosted = self.reuse.seats.seat.replace(before).is_none();
    }
}
