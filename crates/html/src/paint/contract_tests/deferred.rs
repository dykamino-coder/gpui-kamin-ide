//! The paint of a block deferred past its draw (`coordinator::capture`): the
//! lines of the block and its positioned jobs go to the queues of the stack's
//! frame and are captured by the record of the block, what the lines defer
//! themselves by the record of the lines; anything else that left the draw
//! makes the record incomplete.

use super::{Events, collect, draw, probe};
use crate::hooks::{IntoHooked, Wrap};
use crate::paint::coordinator::{LineCapture, PaintInline, PaintLast, capture};
use gpui::{AnyElement, App, Bounds, IntoElement, ParentElement, Pixels, Window, div};
use std::{cell::RefCell, rc::Rc};

type Slot = Rc<RefCell<Option<Rc<LineCapture>>>>;

struct Capturing {
    child: AnyElement,
    slot: Slot,
}

impl Wrap for Capturing {
    fn paint_boundary(&self) -> bool {
        false
    }

    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn paint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        let ((), deferred) = capture(window, |window| self.child.paint(window, cx));
        self.slot.replace(Some(deferred));
    }
}

fn inline(child: AnyElement) -> AnyElement {
    PaintInline::new(child).into_any_element()
}

fn positioned(name: &'static str, events: &Events) -> AnyElement {
    PaintLast::new(probe(name, events))
        .key(1)
        .into_any_element()
}

/// Draw `block` as a capturing block between two flow siblings of a stacking
/// context; the record of its deferred paint.
fn captured(events: &Events, block: impl FnOnce() -> AnyElement) -> Rc<LineCapture> {
    let slot = Slot::default();
    draw(|| {
        let block = Capturing {
            child: block(),
            slot: slot.clone(),
        };
        collect(vec![
            probe("before", events),
            block.hooked(),
            probe("after", events),
        ])
    });
    slot.take().expect("the block painted")
}

#[test]
fn lines_of_a_block_are_captured_where_the_stacking_context_paints_them() {
    let events = Events::default();
    let deferred = captured(&events, || {
        div()
            .child(probe("flow", &events))
            .child(inline(probe("line", &events)))
            .into_any_element()
    });
    let painted: Vec<_> = events
        .borrow()
        .iter()
        .filter_map(|&(phase, name)| (phase == "paint").then_some(name))
        .collect();
    assert_eq!(painted, ["before", "flow", "after", "line"]);
    assert!(deferred.complete(), "the line was painted after the block");
    assert_eq!(deferred.line_count(), 1);
}

#[test]
fn consecutive_lines_of_a_block_are_kept_as_one_output_range() {
    let events = Events::default();
    let deferred = captured(&events, || {
        div()
            .child(inline(probe("first", &events)))
            .child(probe("flow", &events))
            .child(inline(probe("second", &events)))
            .into_any_element()
    });
    let painted: Vec<_> = events
        .borrow()
        .iter()
        .filter_map(|&(phase, name)| (phase == "paint").then_some(name))
        .collect();
    assert_eq!(painted, ["before", "flow", "after", "first", "second"]);
    assert!(deferred.complete());
    // Both jobs ran one after the other at the end of the stacking context:
    // their output is one range, not one record per line.
    assert_eq!(deferred.line_count(), 1);
}

#[test]
fn lines_drained_inside_the_block_stay_in_its_output() {
    let events = Events::default();
    let deferred = captured(&events, || {
        collect(vec![inline(probe("line", &events))]).into_any_element()
    });
    assert!(deferred.complete());
    assert_eq!(
        deferred.line_count(),
        0,
        "an inner stacking context drained it"
    );
}

#[test]
fn positioned_paint_deferred_past_the_block_is_captured_as_its_job() {
    let events = Events::default();
    let deferred = captured(&events, || {
        div()
            .child(positioned("positioned", &events))
            .child(probe("flow", &events))
            .into_any_element()
    });
    let painted: Vec<_> = events
        .borrow()
        .iter()
        .filter_map(|&(phase, name)| (phase == "paint").then_some(name))
        .collect();
    assert_eq!(painted, ["before", "flow", "after", "positioned"]);
    assert!(deferred.complete(), "the job was painted by the collector");
    assert_eq!((deferred.job_count(), deferred.line_count()), (1, 0));
}

#[test]
fn a_job_keeps_the_lines_and_jobs_it_defers_itself() {
    let events = Events::default();
    let deferred = captured(&events, || {
        let inner = div()
            .child(inline(probe("line", &events)))
            .child(positioned("nested", &events));
        div()
            .child(PaintLast::new(inner.into_any_element()).key(1))
            .child(positioned("sibling", &events))
            .into_any_element()
    });
    assert!(deferred.complete(), "what the job deferred was painted too");
    // The nested job and the line belong to the first job, not to the block.
    assert_eq!((deferred.job_count(), deferred.line_count()), (2, 0));
}

#[test]
fn a_job_admitted_after_the_block_painted_is_not_its_job() {
    let events = Events::default();
    let slot = Slot::default();
    draw(|| {
        let block = Capturing {
            child: probe("flow", &events),
            slot: slot.clone(),
        };
        collect(vec![block.hooked(), positioned("later", &events)])
    });
    let deferred = slot.take().expect("the block painted");
    assert!(deferred.complete());
    assert_eq!(deferred.job_count(), 0);
}

#[test]
fn lines_keep_the_jobs_they_defer_themselves() {
    let events = Events::default();
    let deferred = captured(&events, || {
        let line = div()
            .child(positioned("positioned", &events))
            .child(probe("line", &events));
        inline(line.into_any_element())
    });
    let painted: Vec<_> = events
        .borrow()
        .iter()
        .filter_map(|&(phase, name)| (phase == "paint").then_some(name))
        .collect();
    assert_eq!(painted, ["before", "after", "line", "positioned"]);
    assert!(deferred.complete(), "the job of the line was painted too");
    // The job belongs to the line, not to the block.
    assert_eq!((deferred.job_count(), deferred.line_count()), (0, 1));
}
