//! KaminIDE patch: budgeted incoming-subtree preparation on retained layout.

use super::*;
use crate::LayerHandle;
use paint_snapshot::PreparationCtx;
use std::time::{Duration, Instant};

thread_local! {
    static ACTIVE: RefCell<Option<PreparedSubtrees>> = const { RefCell::new(None) };
}

pub(crate) fn active() -> Option<PreparedSubtrees> { ACTIVE.with(|q| q.borrow().clone()) }

/// Whether far children must be retained for future preparation. Host-level
/// culls may not discard an unpainted child while this owner is active.
pub fn preparing_subtrees(window: &Window) -> bool {
    active().is_some() && PreparationCtx::available(window)
}

struct Job {
    element: AnyElement,
    context: PreparationCtx,
    slot: LayerHandle,
    destination: Option<(Point<Pixels>, Bounds<Pixels>)>,
}

#[derive(Default)]
struct Pending {
    waiting: Vec<Job>,
    ready: Vec<Job>,
}

/// One document generation's outstanding paint work. The host owns this queue
/// beside its retained layout tree and invalidates both on changes to inputs.
#[derive(Clone, Default)]
pub struct PreparedSubtrees(Rc<RefCell<Pending>>);

impl PreparedSubtrees {
    /// Enter only while constructing or prepainting the owner's retained tree.
    pub fn enter<R>(&self, f: impl FnOnce() -> R) -> R {
        struct Restore(Option<PreparedSubtrees>);
        impl Drop for Restore {
            fn drop(&mut self) { ACTIVE.with(|q| *q.borrow_mut() = self.0.take()); }
        }
        let _restore = Restore(ACTIVE.with(|q| q.replace(Some(self.clone()))));
        f()
    }

    pub(crate) fn push(&self, element: AnyElement, context: PreparationCtx, slot: LayerHandle) {
        self.0.borrow_mut().waiting.push(Job { element, context, slot, destination: None });
    }

    /// Keep the last complete placement while a jump's visible children are
    /// prepared. Geometry and input remain in that placement; the logical
    /// scroll request is left intact. No content along the jump is visited.
    pub fn protect(&self, window: &Window, plan: &mut ScrollReplay) -> bool {
        let mut blocked = false;
        let mut pending = self.0.borrow_mut();
        let Pending { waiting, ready } = &mut *pending;
        for job in waiting.iter_mut().chain(ready.iter_mut()) {
            job.destination = job.context.destination(window, plan);
            blocked |= job.destination.is_some_and(|target| job.context.distance_to(target) == px(0.));
        }
        if blocked { plan.hold(window); }
        blocked
    }

    /// Remap saved dispatch parents after copying the owning document's output.
    pub fn replayed(&self, old: &RetainedPrepaint, next: &RetainedPrepaint) {
        let mut pending = self.0.borrow_mut();
        let Pending { waiting, ready } = &mut *pending;
        for job in waiting.iter_mut().chain(ready.iter_mut()) { job.context.remap(old, next); }
    }

    /// Prepare incoming children nearest the current scrollport first. A child
    /// is visited once; no request_layout or compute_layout runs here.
    /// The caller includes this output in its retained prepaint range.
    pub fn prepaint(&self, window: &mut Window, cx: &mut App, budget: Duration) -> usize {
        // Finish already prepainted children before adding more paint work.
        if !self.0.borrow().ready.is_empty() { return 0; }
        let started = Instant::now();
        let mut count = 0;
        loop {
            if count != 0 && started.elapsed() >= budget { break; }
            let next = {
                let pending = self.0.borrow();
                pending.waiting.iter().enumerate().filter_map(|(i, job)| {
                    job.destination.map(|target| job.context.distance_to(target))
                        .or_else(|| job.context.distance(window)).map(|distance| (i, distance))
                }).filter(|(_, distance)| *distance <= ScrollCull::interest_margin())
                    .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
                    .map(|(i, _)| i)
            };
            let Some(next) = next else { break };
            let mut job = self.0.borrow_mut().waiting.swap_remove(next);
            self.enter(|| job.context.enter(window, |window| job.element.prepaint(window, cx)));
            self.0.borrow_mut().ready.push(job);
            count += 1;
        }
        let more = self.0.borrow().waiting.iter().any(|job| {
            job.destination.map(|target| job.context.distance_to(target))
                .or_else(|| job.context.distance(window))
                .is_some_and(|distance| distance <= ScrollCull::interest_margin())
        });
        if more || count != 0 {
            window.on_next_frame(|window, _| window.refresh());
        }
        count
    }

    /// Publish prepared children into the ordered slots reserved by the first
    /// paint. A previously submitted frame retains its immutable old content.
    pub fn paint(&self, window: &mut Window, cx: &mut App, budget: Duration) -> usize {
        let started = Instant::now();
        let mut count = 0;
        loop {
            if count != 0 && started.elapsed() >= budget { break; }
            let Some(mut job) = self.0.borrow_mut().ready.pop() else { break };
            let shift = job.context.shift(window);
            let (_, scene) = self.enter(|| window.with_isolated_scene(|window| {
                // Independent subtree runs must not index the surrounding layer.
                window.next_frame.scene.in_group = false;
                window.next_frame.scene.book.record_runs = Some(Box::default());
                job.context.enter(window, |window| job.element.paint(window, cx));
            }));
            job.slot.publish_subtree(scene.copy_record((Point::default() - shift).scale(window.scale_factor()), None));
            count += 1;
        }
        if !self.0.borrow().ready.is_empty() {
            window.on_next_frame(|window, _| window.refresh());
        }
        count
    }

    /// Outstanding children, including those whose prepaint is ready to paint.
    pub fn pending(&self) -> usize {
        let pending = self.0.borrow();
        pending.waiting.len() + pending.ready.len()
    }
}

impl Window {
    pub(crate) fn paint_prepared_slot(&mut self, layer: &LayerHandle) {
        let Some(bounds) = layer.content().bounds() else { return };
        // A block record cannot outlive the preparation owner while containing
        // one of its mutable slots. Refuse only that enclosing block's record.
        let scene = &self.next_frame.scene;
        retained::ink_taint(&scene.ink, scene.ink_scope);
        scoped_ink(scene.ink_scope, |sink| sink.taint_in(scene.ink_scope));
        let scale = self.scale_factor();
        self.next_frame.with_scene_node(scale, |scene| {
            scene.mark_layer(bounds);
            scene.insert_layer(layer, bounds);
        });
    }
}

#[cfg(test)]
mod tests;
