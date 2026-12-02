//! Capture dispatch identity at admission; join and count each candidate once.

use super::{Recorder, join::Pending, merge, sample::Input};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    time::Instant,
};

#[derive(Default)]
pub(super) struct Counts {
    pub candidates: usize,
    pub linked: usize,
    pub dispatches: HashSet<Instant>,
}

#[derive(Default)]
pub(super) struct Links(pub HashMap<u64, Counts>);

impl Links {
    pub fn collect(pending: &mut [Pending], inputs: &[Input]) -> Self {
        let inputs: HashMap<_, _> = inputs.iter().map(|i| (i.start, *i)).collect();
        let mut links = Self::default();
        for p in pending {
            if p.input.is_none() {
                p.input = p.dispatch.and_then(|id| inputs.get(&id).copied());
            }
            let count = links.0.entry(p.draw).or_default();
            count.candidates += 1;
            if let Some(input) = p.input.filter(|i| i.invalidated) {
                count.linked += 1;
                count.dispatches.insert(input.start);
            }
        }
        links
    }
}

impl Recorder {
    pub fn action(&mut self, action: &str, at: Instant, fields: Value) {
        self.action_at(action, at, (self.os_time)(), fields);
    }

    pub(super) fn action_at(
        &mut self,
        action: &str,
        at: Instant,
        os: Option<Instant>,
        fields: Value,
    ) {
        self.action_input(action, at, os, None, fields);
    }

    pub fn action_input(
        &mut self,
        action: &str,
        at: Instant,
        os: Option<Instant>,
        dispatch: Option<Instant>,
        fields: Value,
    ) {
        self.actions += 1;
        let mut line = json!({"action": action});
        merge(&mut line, fields);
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
