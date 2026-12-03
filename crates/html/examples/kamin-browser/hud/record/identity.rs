//! Capture dispatch identity at admission; join and count each candidate once.

use super::{Recorder, join::Pending, merge, sample::Input};
use crate::origin::{ActionStart, Origin};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    time::Instant,
};

#[cfg(test)]
thread_local! {
    pub(super) static FRAME_COUNT_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[derive(Default)]
pub(super) struct Counts {
    pub candidates: usize,
    pub linked: usize,
    pub dispatches: HashSet<Instant>,
}

impl Counts {
    fn add(&mut self, input: Option<Input>) {
        self.candidates += 1;
        if let Some(input) = input.filter(|i| i.invalidated) {
            self.linked += 1;
            self.dispatches.insert(input.start);
        }
    }
}

#[derive(Default)]
pub(super) struct WindowCounts {
    counts: Counts,
    html_candidates: HashMap<u64, usize>,
}

#[derive(Default)]
pub(super) struct Links(pub HashMap<u64, Counts>, pub HashMap<Instant, WindowCounts>);

impl Links {
    pub fn collect(
        pending: &mut [Pending],
        inputs: &[Input],
        windows: &HashMap<Instant, Instant>,
    ) -> Self {
        let inputs: HashMap<_, _> = inputs.iter().map(|i| (i.start, *i)).collect();
        let mut links = Self::default();
        for p in pending {
            if p.input.is_none() {
                p.input = p.dispatch.and_then(|id| inputs.get(&id).copied());
            }
            links.0.entry(p.draw).or_default().add(p.input);
            if let Some(draw) = p.dispatch.and_then(|id| windows.get(&id)) {
                let window = links.1.entry(*draw).or_default();
                window.counts.add(p.input);
                // Count the intersection once, while the action is being linked.
                *window.html_candidates.entry(p.draw).or_default() += 1;
            }
        }
        links
    }

    pub fn for_frame(
        &self,
        window: Instant,
        draws: impl Iterator<Item = u64>,
    ) -> (usize, usize, usize) {
        #[cfg(test)]
        FRAME_COUNT_CALLS.with(|calls| calls.set(calls.get() + 1));
        let window = self.1.get(&window);
        let mut candidates = window.map_or(0, |w| w.counts.candidates);
        let mut linked = window.map_or(0, |w| w.counts.linked);
        let mut dispatches = HashSet::new();
        for draw in draws {
            if let Some(html) = self.0.get(&draw) {
                // Window links refine causality, not the set of waiting HTML actions.
                candidates += html.candidates;
                if let Some(window) = window {
                    candidates -= window.html_candidates.get(&draw).copied().unwrap_or(0);
                } else {
                    linked += html.linked;
                    dispatches.extend(html.dispatches.iter().copied());
                }
            }
        }
        (
            candidates,
            linked,
            window.map_or(dispatches.len(), |w| w.counts.dispatches.len()),
        )
    }
}

impl Recorder {
    pub(super) fn timestamp_id(&self, at: Instant) -> String {
        match at.checked_duration_since(self.started) {
            Some(d) => d.as_nanos().to_string(),
            None => format!("-{}", (self.started - at).as_nanos()),
        }
    }

    pub fn action(&mut self, action: &str, start: ActionStart, fields: Value) {
        self.action_input(action, start, (self.os_time)(), fields);
    }

    pub fn action_input(
        &mut self,
        action: &str,
        start: ActionStart,
        os: Option<Instant>,
        fields: Value,
    ) {
        let ActionStart { at, origin } = start;
        self.actions += 1;
        let mut line = json!({"action": action});
        merge(&mut line, fields);
        let dispatch = match origin {
            Origin::Dispatch(id) => {
                line["origin"] = json!({"kind": "dispatch", "id": self.timestamp_id(id)});
                Some(id)
            }
            Origin::Autonomous(source) => {
                line["origin"] = json!({"kind": "autonomous", "source": source.name(),
                    "at_ns": self.timestamp_id(at)});
                None
            }
        };
        self.pending.push(Pending {
            at,
            os,
            dispatch,
            draw: kamin_html::why::open_draw(),
            line,
            input: None,
            waited: 0,
        });
    }
}
