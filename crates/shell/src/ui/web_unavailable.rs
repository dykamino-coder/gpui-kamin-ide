//! Карточка веб-панели, когда CEF в этом процессе не поднялся.
//!
//! Раньше такие панели вечно показывали скелет загрузки: «нет CEF» не
//! отличалось от «вью ещё грузится». Визуал — та же карточка, что у ошибки
//! загрузки (`webview_skeleton::load_error`): иконка, заголовок, подсказка и
//! кнопка в стиле Retry; действие — перезапуск приложения.

use gpui::AnyElement;
use gpui::prelude::*;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use crate::web::{Outcome, Unavailable};

/// Заголовок и подсказка карточки по состоянию.
pub(crate) fn texts(state: Unavailable) -> (&'static str, String) {
    match state.outcome {
        Outcome::ProfileBusy(_) if !state.profile_free => (
            "Previous KaminADE window is still closing",
            "Web panels will reload automatically when it exits.".into(),
        ),
        Outcome::ProfileBusy(_) => (
            "Web panels are ready to reload",
            "Save your changes, then restart KaminADE.".into(),
        ),
        Outcome::Failed(code) => (
            "Web panels are unavailable",
            format!("The web engine did not start (code {code}). Restarting KaminADE may help."),
        ),
        Outcome::Live => ("Web panels are unavailable", String::new()),
    }
}

pub fn card(state: Unavailable, tx: &Sender<ShellEvent>, p: &'static Palette) -> AnyElement {
    let (title, hint) = texts(state);
    let restart = ShellEvent::Term(TermEvent::RestartForWeb(true));
    // While the window before holds the profile, another restart meets it again.
    let helps = !matches!(state.outcome, Outcome::ProfileBusy(_)) || state.profile_free;
    super::webview_skeleton::notice_card(
        // A wait, not a fault.
        "history",
        title,
        hint,
        helps.then_some(("wv-restart", "Restart now", restart)),
        tx,
        p,
    )
    .child(crate::probe::registry::probe_area("web-unavailable"))
    .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(outcome: Outcome, profile_free: bool) -> Unavailable {
        Unavailable {
            outcome,
            profile_free,
        }
    }

    #[test]
    fn busy_profile_promises_automatic_reload() {
        let (title, hint) = texts(state(Outcome::ProfileBusy(24), false));
        assert_eq!(title, "Previous KaminADE window is still closing");
        assert!(hint.contains("automatically"));
    }

    #[test]
    fn free_profile_with_unsaved_edits_asks_to_save() {
        let (_, hint) = texts(state(Outcome::ProfileBusy(21), true));
        assert!(hint.starts_with("Save your changes"));
    }

    #[test]
    fn other_failure_names_the_exit_code() {
        let (_, hint) = texts(state(Outcome::Failed(38), false));
        assert!(hint.contains("code 38"));
    }
}
