use super::Views;

#[test]
fn creation_before_first_layout_cannot_leave_an_untracked_hidden_browser() {
    let mut views = Views::default();
    assert!(!views.start_hidden("chat", false));
    views.asleep.insert("chat".into());
    assert!(views.start_hidden("chat", false));
    assert!(views.asleep.remove("chat"));
    assert!(!views.start_hidden("chat", false));
}

#[test]
fn restoring_the_window_can_wake_a_browser_created_while_minimized() {
    let mut views = Views {
        window_hidden: true,
        ..Default::default()
    };
    views.visible.insert("chat".into());
    assert!(views.start_hidden("chat", false));
    assert!(views.asleep.remove("chat"));
    views.window_hidden = false;
    assert!(!views.start_hidden("chat", false));
    views.asleep.insert("editor".into());
    assert!(!views.start_hidden("editor", true));
}
