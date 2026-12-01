//! Bounded, document-owned wall-clock phases of a retained root attempt.
//! Inclusive intervals contain nested phases; exclusive intervals partition work.
//! The host gap includes all host work between this root's callbacks.

use serde_json::{Value, json};
use std::{
    cell::RefCell,
    rc::Rc,
    time::{Duration, Instant},
};

mod attempt;

const LIMIT: usize = 64;
/// One list of names for the root report and the rebuild ledger's draws.
const NAMES: [&str; 6] = kamin_style::journal::ROOT_PHASES;

#[derive(Clone, Copy)]
pub(crate) enum Phase {
    Build,
    RequestLayout,
    Layout,
    HostLayout,
    Prepaint,
    Paint,
}

/// Lazy storage: an unobserved document allocates no trace and reads no clock.
#[derive(Clone, Default)]
pub(crate) struct Journal(RefCell<Option<Rc<RefCell<Log>>>>);

#[derive(Default)]
struct Log {
    document: Option<u64>,
    next: u64,
    attempts: Vec<Attempt>,
    dropped: u64,
    work: [u64; 5],
    /// The draw of the last `request_layout` and its calls in that draw.
    draw: Option<(gpui::PaintPassId, u32)>,
}

/// Actual engine entry points, including replay. A host-only frame calls none.
#[derive(Clone, Copy)]
pub(crate) enum Work {
    UpdateRendering,
    RenderViewport,
    RequestLayout,
    Prepaint,
    Paint,
}

fn work_json(calls: [u64; 5]) -> Value {
    json!({"total": calls.iter().sum::<u64>(),
        "update_rendering": calls[0], "render_viewport": calls[1],
        "request_layout": calls[2], "prepaint": calls[3], "paint": calls[4]})
}

#[derive(Clone, Default)]
pub(crate) struct Attempt(Option<Rc<RefCell<Data>>>);

struct Data {
    identity: Value,
    inclusive: [Duration; 6],
    exclusive: [Duration; 6],
    calls: [u64; 6],
    active: Option<Phase>,
    changed: Option<Instant>,
    gap: Option<Instant>,
    live: bool,
    painted: bool,
}

pub(crate) struct Scope(Option<(Attempt, Phase, Option<Phase>, Instant)>);

impl Journal {
    pub(crate) fn called(&self, work: Work) {
        if super::enabled() {
            let owner: Rc<RefCell<Log>> = self
                .0
                .borrow_mut()
                .get_or_insert_with(Default::default)
                .clone();
            owner.borrow_mut().work[work as usize] += 1;
        }
    }

    /// The number of this `request_layout` of the document in the draw `pass`
    /// (1: the first), recorded in the rebuild ledger with its initiator.
    #[track_caller]
    pub(crate) fn layout_call(&self, pass: gpui::PaintPassId) {
        let owner: Rc<RefCell<Log>> = (self.0.borrow_mut())
            .get_or_insert_with(Default::default)
            .clone();
        let mut log = owner.borrow_mut();
        let call = match &mut log.draw {
            Some((last, calls)) if *last == pass => {
                *calls += 1;
                *calls
            }
            draw => {
                *draw = Some((pass, 1));
                1
            }
        };
        kamin_style::journal::layout_call(call);
    }

    pub(crate) fn begin(
        &self,
        document: u64,
        tree: u64,
        prepared: bool,
        opts: &crate::RenderOpts,
        root_scroller: bool,
    ) -> Attempt {
        if !super::enabled() {
            return Attempt::default();
        }
        let owner: Rc<RefCell<Log>> = self
            .0
            .borrow_mut()
            .get_or_insert_with(Default::default)
            .clone();
        let mut log = owner.borrow_mut();
        let document = *log.document.get_or_insert(document);
        log.next += 1;
        let full = log.attempts.len() == LIMIT;
        // Past the bound an attempt is not reported, but it is still timed:
        // its draw closes with its phases in the rebuild ledger.
        log.dropped += u64::from(full);
        let attempt = Attempt(Some(Rc::new(RefCell::new(Data {
            identity: json!({"document": document, "tree": tree, "attempt": log.next,
                "prepared": prepared, "viewport": opts.viewport,
                "freeze_scrollbars": opts.cx.deferred.freeze_scrollbars,
                "root_scroller": root_scroller}),
            inclusive: [Duration::ZERO; 6],
            exclusive: [Duration::ZERO; 6],
            calls: [0; 6],
            active: None,
            changed: None,
            gap: None,
            live: true,
            painted: false,
        }))));
        if !full {
            log.attempts.push(attempt.clone());
        }
        attempt
    }

    /// A checkpoint invalidates pending gaps and scopes, including abandoned roots.
    pub(crate) fn take(&self) -> Value {
        let Some(stored) = self.0.borrow().clone() else {
            return json!({"clock": "wall", "attempts": [], "dropped": 0,
                "work_calls": work_json([0; 5])});
        };
        let owner: Rc<RefCell<Log>> = stored;
        let mut log = owner.borrow_mut();
        let attempts: Vec<Value> = log
            .attempts
            .drain(..)
            .map(|attempt| {
                let cell: &RefCell<Data> = attempt.0.as_deref().unwrap();
                let mut data = cell.borrow_mut();
                data.live = false;
                let mut out = data.identity.clone();
                out["painted"] = json!(data.painted);
                out["pending_host_layout"] = json!(data.gap.take().is_some());
                for (i, name) in NAMES.iter().enumerate() {
                    out["phases_ms"][name] = json!({
                        "inclusive": data.inclusive[i].as_secs_f64() * 1000.,
                        "exclusive": data.exclusive[i].as_secs_f64() * 1000.,
                        "calls": data.calls[i],
                    });
                }
                out["exclusive_total_ms"] =
                    json!(data.exclusive.iter().sum::<Duration>().as_secs_f64() * 1000.);
                out
            })
            .collect();
        json!({"clock": "wall", "attempts": attempts, "dropped": std::mem::take(&mut log.dropped),
            "work_calls": work_json(std::mem::take(&mut log.work))})
    }
}

#[cfg(test)]
mod tests;
