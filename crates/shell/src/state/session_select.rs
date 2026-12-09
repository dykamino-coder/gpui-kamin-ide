//! Which chat the shell shows while the host has not yet confirmed the last
//! click. Every click is a new selection generation; a host snapshot that
//! still names an earlier choice does not move the shell back to it, and a
//! refusal of the latest generation restores what the host last confirmed.

#[derive(Debug, Default)]
pub(crate) struct SessionSelection {
    generation: u64,
    /// The latest click the host has not confirmed yet.
    intent: Option<(u64, String)>,
    /// The active session of the last host snapshot.
    host_active: Option<String>,
}

impl SessionSelection {
    /// A click on `id`: its generation, to send with the request.
    pub(crate) fn begin(&mut self, id: &str) -> u64 {
        self.generation += 1;
        self.intent = Some((self.generation, id.to_string()));
        self.generation
    }

    /// A host snapshot named `host_active`; returns the session to show.
    pub(crate) fn reconcile(&mut self, host_active: Option<String>) -> Option<String> {
        self.host_active.clone_from(&host_active);
        match &self.intent {
            Some((_, want)) if host_active.as_deref() == Some(want.as_str()) => {
                self.intent = None;
                host_active
            }
            Some((_, want)) => Some(want.clone()),
            None => host_active,
        }
    }

    /// The host refused `generation`. When it is the latest click, the
    /// selection falls back to the host's: `Some(session to show)`.
    pub(crate) fn failed(&mut self, generation: u64) -> Option<Option<String>> {
        if self.intent.as_ref().is_some_and(|(g, _)| *g == generation) {
            self.intent = None;
            return Some(self.host_active.clone());
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::SessionSelection;

    fn some(id: &str) -> Option<String> {
        Some(id.to_string())
    }

    #[test]
    fn a_late_snapshot_of_an_earlier_click_does_not_switch_back() {
        let mut selection = SessionSelection::default();
        selection.reconcile(some("a"));
        selection.begin("b");
        selection.begin("c");
        // The host has applied B (its request ran last on the old path).
        assert_eq!(selection.reconcile(some("b")), some("c"));
        // C confirmed: the selection follows the host again.
        assert_eq!(selection.reconcile(some("c")), some("c"));
        assert_eq!(selection.reconcile(some("d")), some("d"));
    }

    #[test]
    fn a_refused_latest_click_restores_the_host_selection() {
        let mut selection = SessionSelection::default();
        selection.reconcile(some("a"));
        let b = selection.begin("b");
        let c = selection.begin("c");
        assert_eq!(
            selection.failed(b),
            None,
            "an older refusal changes nothing"
        );
        assert_eq!(selection.failed(c), Some(some("a")));
        assert_eq!(selection.reconcile(some("a")), some("a"));
    }
}
