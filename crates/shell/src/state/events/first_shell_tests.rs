//! Initial directory selection with the real workspace event handler and no PTY.
use crate::{host_link::ShellEvent, state::model::RootView};
use gpui::{AppContext as _, TestAppContext};

fn setup(cx: &mut TestAppContext) -> gpui::Entity<RootView> {
    let (tx, _) = smol::channel::unbounded();
    cx.new(|cx| RootView::initial_state(tx, cx))
}

#[gpui::test]
fn first_shell_waits_for_a_late_folder(cx: &mut TestAppContext) {
    let root = setup(cx);
    root.update(cx, |view, cx| {
        let path =
            crate::file_names::absolute(crate::test_temp::dir("first-shell").to_str().unwrap());
        let waiting = !view.term.wants_shell(true);
        view.apply(ShellEvent::Workspace(Ok(Some(path.clone()))), cx);
        assert!(waiting, "a shell could start before the folder report");
        assert!(view.term.wants_shell(true));
        assert_eq!(
            view.shell_directory(view.term.pending_cwd.clone()),
            Some(path)
        );
        assert!(!view.term.wants_shell(false));
    });
}

#[gpui::test]
fn first_shell_starts_at_home_after_no_folder_report(cx: &mut TestAppContext) {
    let root = setup(cx);
    root.update(cx, |view, cx| {
        assert!(!view.term.wants_shell(true));
        view.apply(ShellEvent::Workspace(Ok(None)), cx);
        assert!(view.term.wants_shell(true));
        assert_eq!(view.shell_directory(None), None);
    });
}

#[gpui::test]
fn first_shell_falls_back_only_on_failure_not_a_disconnect(cx: &mut TestAppContext) {
    let root = setup(cx);
    root.update(cx, |view, cx| {
        view.apply(ShellEvent::WsDisconnected, cx);
        assert!(!view.term.wants_shell(true));
        view.apply(ShellEvent::Workspace(Err("host stopped".into())), cx);
        assert!(view.term.wants_shell(true));
        assert_eq!(view.shell_directory(None), None);
    });
}

#[gpui::test]
fn first_shell_explicit_directory_wins_even_before_a_report(cx: &mut TestAppContext) {
    let root = setup(cx);
    root.update(cx, |view, _| {
        let path = String::from("C:/explicit");
        view.term.pending_cwd = Some(path.clone());
        assert!(view.term.wants_shell(true));
        view.workspace = Some("C:/session".into());
        let explicit = view.term.pending_cwd.take();
        assert_eq!(view.shell_directory(explicit), Some(path));
    });
}

#[gpui::test]
fn first_shell_profile_choice_waits_for_the_workspace(cx: &mut TestAppContext) {
    let root = setup(cx);
    let profile = crate::term::ShellProfile {
        id: "test".into(),
        label: "Test".into(),
        program: "nonexistent-kaminide-test-shell".into(),
        args: Vec::new(),
        icon: "terminal",
    };
    root.update(cx, |view, cx| {
        view.spawn_shell(&profile);
        assert!(view.term.terminals.is_empty());
        assert_eq!(view.term.requested_profiles.len(), 1);
        view.apply(ShellEvent::Workspace(Ok(None)), cx);
        assert!(view.term.requested_profiles.is_empty());
        assert_eq!(view.term.terminals.len(), 1);
        assert!(!view.term.wants_shell(true));
    });
}
