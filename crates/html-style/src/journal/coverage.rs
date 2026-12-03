//! Complete publication coverage, independent of the bounded cause examples.

use std::{collections::BTreeSet, panic::Location, thread::ThreadId};

struct OutputEvent {
    owner: u64,
    output: usize,
    identity: u64,
    detail: String,
}

// The existing journal owns diagnostics; taking its report preserves live producers.
pub(super) struct State {
    pub journal: super::Journal,
    publications: Vec<(ThreadId, Publication)>,
}
impl State {
    pub const fn new() -> Self {
        Self {
            journal: super::Journal::new(),
            publications: Vec::new(),
        }
    }
}
#[derive(Default)]
struct Publication {
    outputs: Vec<OutputEvent>,
    context: Option<String>,
}
fn with_publication<R>(f: impl FnOnce(&mut Publication) -> R) -> R {
    let here = std::thread::current().id();
    let mut state = super::JOURNAL.lock();
    let at = state
        .publications
        .iter()
        .position(|(id, _)| *id == here)
        .unwrap_or_else(|| {
            state.publications.push((here, Publication::default()));
            state.publications.len() - 1
        });
    f(&mut state.publications[at].1)
}

/// A producer's structural input, kept only while its outputs are constructed.
pub struct LayoutOutputContext(Option<String>, bool);

impl Drop for LayoutOutputContext {
    fn drop(&mut self) {
        if self.1 {
            with_publication(|state| state.context = self.0.take());
        }
    }
}

pub fn layout_output_context(detail: impl FnOnce() -> String) -> LayoutOutputContext {
    let enabled = super::enabled() && super::kept_here();
    let previous = enabled.then(|| {
        let detail = detail();
        with_publication(|state| state.context.replace(detail))
    });
    LayoutOutputContext(previous.flatten(), enabled)
}

/// Candidate-local provenance, allocated only for an enabled journal.
pub fn layout_output_event(owner: u64, output: usize, event: &'static str, identity: u64) {
    if super::enabled() && super::kept_here() {
        with_publication(|state| {
            state.outputs.push(OutputEvent {
                owner,
                output,
                identity,
                detail: if event == "created: text producer" {
                    format!("{event}; input={:?}", state.context)
                } else {
                    event.into()
                },
            });
        });
    }
}

/// Identify the real producer, including outputs without inline spans.
pub fn layout_output_producer(output: usize, site: &'static Location<'static>) {
    if super::enabled() && super::kept_here() {
        with_publication(|state| {
            state.outputs.push(OutputEvent {
                owner: 0,
                output,
                identity: 0,
                detail: format!("created: FlowOutputs at {}:{}", site.file(), site.line()),
            })
        });
    }
}

/// Drop the previous candidate's diagnostic provenance before rebuilding.
pub fn clear_layout_outputs() {
    let here = std::thread::current().id();
    super::JOURNAL
        .lock()
        .publications
        .retain(|(id, _)| *id != here);
}

pub(super) fn clear_all_layout_outputs() {
    super::JOURNAL.lock().publications.clear();
}

/// The actual transfer chain for one uncovered box, rather than a guessed cause.
pub fn layout_output_chain(owner: u64) -> Vec<String> {
    with_publication(|state| {
        let outputs = &state.outputs;
        let identities: BTreeSet<_> = outputs
            .iter()
            .filter(|e| e.owner == owner && e.identity != 0)
            .map(|e| e.identity)
            .collect();
        let related: BTreeSet<_> = outputs
            .iter()
            .filter(|e| identities.contains(&e.identity))
            .map(|e| e.output)
            .collect();
        outputs
            .iter()
            .filter(|e| {
                e.owner == owner || related.contains(&e.output) || identities.contains(&e.identity)
            })
            .map(|e| {
                format!(
                    "owner={:#x} output={:#x} identity={:#x}: {}",
                    e.owner, e.output, e.identity, e.detail
                )
            })
            .collect()
    })
}

/// Missing physical outputs grouped by input box class and producer route.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct MissingLayoutGroup {
    pub kind: String,
    pub route: String,
    pub count: usize,
    pub example: String,
}

/// One final candidate's completeness, including successful empty reports.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LayoutCoverage {
    pub required: usize,
    pub missing: usize,
    pub groups: Vec<MissingLayoutGroup>,
}

/// Preserve every group even when unrelated causes have filled their budget.
pub fn layout_coverage(report: LayoutCoverage) {
    if super::enabled() && super::kept_here() {
        super::with(|journal| journal.layout_coverage.push(report));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nested_producers_restore_their_input_context() {
        let (_guard, _reader) = super::super::test_reader();
        clear_layout_outputs();
        let outer = layout_output_context(|| "outer".into());
        super::super::take();
        {
            let _inner = layout_output_context(|| "inner".into());
            layout_output_event(1, 1, "created: text producer", 0);
        }
        layout_output_event(1, 2, "created: text producer", 0);
        drop(outer);
        layout_output_event(1, 3, "created: text producer", 0);
        let chain = layout_output_chain(1);
        assert!(chain[0].contains("inner"));
        assert!(chain[1].contains("outer"));
        assert!(chain[2].ends_with("input=None"));
        clear_layout_outputs();
    }

    #[test]
    fn missing_owner_chain_includes_the_replacing_producer() {
        let (_guard, _reader) = super::super::test_reader();
        clear_layout_outputs();
        layout_output_producer(11, Location::caller());
        layout_output_event(41, 11, "completed", 0);
        layout_output_event(41, 11, "accepted", 7);
        layout_output_producer(12, Location::caller());
        layout_output_event(0, 12, "replaced", 7);
        layout_output_event(99, 13, "unrelated", 8);
        let chain = layout_output_chain(41);
        assert_eq!(chain.len(), 5);
        assert!(
            chain
                .iter()
                .any(|event| event.contains("output=0xc identity=0x0: created"))
        );
        assert!(
            chain
                .last()
                .unwrap()
                .contains("output=0xc identity=0x7: replaced")
        );
        clear_layout_outputs();
        assert!(layout_output_chain(41).is_empty());
    }

    #[test]
    fn coverage_survives_a_full_cause_budget() {
        let (_guard, _reader) = super::super::test_reader();
        for _ in 0..super::super::CAUSES + 1 {
            super::super::note("test", String::new);
        }
        let report = LayoutCoverage {
            required: 700,
            missing: 600,
            groups: (0..600)
                .map(|n| MissingLayoutGroup {
                    kind: format!("class {n}"),
                    count: 1,
                    ..Default::default()
                })
                .collect(),
        };
        layout_coverage(report.clone());
        let journal = super::super::take();
        assert_eq!(journal.layout_coverage, [report]);
        assert_eq!(journal.dropped, 1);
    }
}
