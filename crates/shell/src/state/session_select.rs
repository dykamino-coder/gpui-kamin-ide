//! Which chat the shell shows while the host has not yet confirmed the last
//! click. Every click is a new selection generation; a host snapshot that
//! still names an earlier choice does not move the shell back to it. The
//! host's answer to the latest click ends the wait: from then on the host's
//! selection is shown, whether it took the click or not (a session deleted
//! meanwhile is answered without an error and without a change).

#[derive(Debug, Default)]
pub(crate) struct SessionSelection {
    pub(super) keys: super::session_keys::SessionKeys,
    pub(super) store: super::session_store::Store,
    pub(super) generation: u64,
    selected_at: Option<std::time::Instant>,
    /// The last one the host has answered.
    answered: u64,
    /// The latest click the host has not confirmed yet.
    intent: Option<(u64, String)>,
    /// Independent of the list revision. Metadata edits carry the same decision.
    revision: Option<u64>,
    /// The active session of the last host decision.
    host_active: Option<String>,
    /// The program has just started: the keyboard is for the open chat.
    pub(super) opening: bool,
    /// The page that was not there when it was to have the keyboard, and what
    /// had it then.
    pub(super) asked: Option<(String, Option<gpui::FocusHandle>)>,
}

impl SessionSelection {
    pub(super) fn numbered(&self) -> bool {
        self.revision.is_some()
    }

    pub(super) fn reconnected(&mut self) {
        self.revision = None;
        self.store.sequence = None;
    }

    pub(super) fn pending(&self) -> Option<(u64, String)> {
        self.intent.clone()
    }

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

    /// The same decision may arrive in either the RPC reply or a snapshot.
    /// A metadata-only update can never outrank a choice. Unnumbered hosts
    /// still work until the first numbered answer.
    pub(super) fn accepts(&mut self, value: &serde_json::Value) -> bool {
        let revision = value["activeRevision"].as_u64();
        if revision < self.revision {
            return false;
        }
        self.revision = revision;
        true
    }

    pub(super) fn answer(&mut self, value: serde_json::Value) -> Option<Option<String>> {
        self.accepts(&value)
            .then(|| value["activeSessionId"].as_str().map(str::to_owned))
    }

    pub(crate) fn reconcile(&mut self, host_active: Option<String>) -> Option<String> {
        self.host_active = host_active;
        self.intent
            .as_ref()
            .map(|(_, id)| id.clone())
            .or_else(|| self.host_active.clone())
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
        let c = selection.begin("c");
        // The host has applied B (its request ran last on the old path).
        assert_eq!(selection.reconcile(some("b")), some("c"));
        // C confirmed: the selection follows the host again.
        assert_eq!(selection.reconcile(some("c")), some("c"));
        assert_eq!(selection.settled(c, Some(some("c"))), None);
        assert_eq!(selection.reconcile(some("d")), some("d"));
    }

    #[test]
    fn only_the_answer_to_the_last_a_ends_a_b_a() {
        let mut s = SessionSelection::default();
        s.reconcile(some("a"));
        let b = s.begin("b");
        let a = s.begin("a");
        assert_eq!(s.reconcile(some("a")), some("a"));
        assert_eq!(s.reconcile(some("b")), some("a"));
        assert_eq!(s.settled(b, Some(some("b"))), None);
        assert!(!s.idle());
        assert_eq!(s.settled(a, Some(some("a"))), None);
        assert!(s.idle());
    }

    #[test]
    fn a_close_beats_the_late_reply_of_the_preceding_selection() {
        let mut s = SessionSelection::default();
        let a = s.begin("a");
        assert!(s.accepts(&serde_json::json!({"activeRevision": 3})));
        s.reconcile(some("b"));
        let reply = s.answer(serde_json::json!({"activeSessionId":"a","activeRevision":2}));
        assert_eq!(s.settled(a, reply), Some(some("b")));
        assert!(!s.accepts(&serde_json::json!({"activeRevision": 2})));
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
