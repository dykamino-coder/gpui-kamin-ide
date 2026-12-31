//! Which chat the shell shows while the host has not yet confirmed the last
//! click. Every click is a new selection generation; a host snapshot that
//! still names an earlier choice does not move the shell back to it. The
//! host's answer to the latest click ends the wait: from then on the host's
//! selection is shown, whether it took the click or not (a session deleted
//! meanwhile is answered without an error and without a change).

#[derive(Debug, Default)]
pub(crate) struct SessionSelection {
    pub(super) store: super::session_store::Store,
    pub(super) generation: u64,
    selected_at: Option<std::time::Instant>,
    /// The last one the host has answered.
    answered: u64,
    /// The latest click the host has not confirmed yet.
    intent: Option<(u64, String)>,
    /// The active session of the last host snapshot.
    host_active: Option<String>,
    /// The program has just started: the keyboard is for the open chat.
    pub(super) opening: bool,
    /// The page that was not there when it was to have the keyboard, and what
    /// had it then.
    pub(super) asked: Option<(String, Option<gpui::FocusHandle>)>,
}

impl SessionSelection {
    /// A click on `id`: its generation, to send with the request.
    pub(crate) fn begin(&mut self, id: &str) -> u64 {
        self.generation += 1;
        self.selected_at = Some(std::time::Instant::now());
        self.intent = Some((self.generation, id.to_string()));
        self.generation
    }

    /// Leaving Zen can start another cover without a click. Only its
    /// own query can confirm it, even if the last click was this chat.
    pub(super) fn choice_since(&self, cover: std::time::Instant) -> Option<u64> {
        self.selected_at
            .filter(|at| *at >= cover)
            .map(|_| self.generation)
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

    /// The host has answered every click: it is where the last one took it.
    pub(crate) fn idle(&self) -> bool {
        self.answered == self.generation
    }

    /// The host answered `generation` with its active session, or refused
    /// (`None`: what it last confirmed stands). When it is the latest click
    /// and the host is not on the clicked session, the selection falls back
    /// to the host's: `Some(session to show)`.
    pub(crate) fn settled(
        &mut self,
        generation: u64,
        answer: Option<Option<String>>,
    ) -> Option<Option<String>> {
        self.answered = self.answered.max(generation);
        let (_, want) = self.intent.as_ref().filter(|(g, _)| *g == generation)?;
        let want = want.clone();
        self.intent = None;
        if let Some(active) = answer {
            self.host_active = active;
        }
        (self.host_active.as_deref() != Some(want.as_str())).then(|| self.host_active.clone())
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
            selection.settled(b, None),
            None,
            "an older refusal changes nothing"
        );
        assert_eq!(selection.settled(c, None), Some(some("a")));
        assert_eq!(selection.reconcile(some("a")), some("a"));
    }

    #[test]
    fn an_answer_that_did_not_take_the_click_ends_the_wait() {
        let mut selection = SessionSelection::default();
        selection.reconcile(some("a"));
        // The clicked session was deleted meanwhile: the host answers with
        // its unchanged selection and sends no snapshot.
        let gone = selection.begin("gone");
        assert_eq!(selection.settled(gone, Some(some("a"))), Some(some("a")));
        assert_eq!(selection.reconcile(some("a")), some("a"));
    }

    #[test]
    fn an_answer_that_took_the_click_keeps_the_selection() {
        let mut selection = SessionSelection::default();
        selection.reconcile(some("a"));
        let b = selection.begin("b");
        assert_eq!(selection.settled(b, Some(some("b"))), None);
        // The host moved on by itself later: the shell follows it.
        assert_eq!(selection.reconcile(some("d")), some("d"));
    }
}
