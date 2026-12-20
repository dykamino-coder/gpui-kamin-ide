//! Проверки переходов перетаскивания.
use super::drag::*;

#[test]
fn enter_once_then_over_then_leave() {
    let mut over = None;
    assert_eq!(
        on_move(&mut over, "chat", true),
        [Step::Enter("chat".into())]
    );
    assert_eq!(
        on_move(&mut over, "chat", true),
        [Step::Over("chat".into())]
    );
    assert_eq!(
        on_move(&mut over, "chat", false),
        [Step::Leave("chat".into())]
    );
    assert_eq!(on_move(&mut over, "chat", false), []);
    assert_eq!(over, None);
}

#[test]
fn moving_to_another_view_leaves_the_first() {
    let mut over = None;
    on_move(&mut over, "chat", true);
    // Другая вью видит движение вне себя: ничего не меняется.
    assert_eq!(on_move(&mut over, "tools", false), []);
    assert_eq!(
        on_move(&mut over, "tools", true),
        [Step::Leave("chat".into()), Step::Enter("tools".into())]
    );
    assert_eq!(over, Some("tools".into()));
}

#[test]
fn drop_without_a_move_enters_first_and_ends_the_session() {
    let mut over = None;
    assert_eq!(
        on_drop(&mut over, "chat"),
        [Step::Enter("chat".into()), Step::Drop("chat".into())]
    );
    assert_eq!(over, None);
    on_move(&mut over, "chat", true);
    assert_eq!(on_drop(&mut over, "chat"), [Step::Drop("chat".into())]);
    assert_eq!(on_exit(&mut over), []);
}

#[test]
fn paths_are_materialized_only_on_entry_even_for_a_fast_drop() {
    let calls = std::cell::Cell::new(0);
    let paths = || {
        calls.set(calls.get() + 1);
        std::sync::Arc::from(["sample.txt".to_owned()])
    };
    let mut over = None;
    for _ in 0..100 {
        run(on_move(&mut over, "test-chat", true), paths, 1.0, 1.0);
        run(on_move(&mut over, "test-tools", false), paths, 1.0, 1.0);
    }
    run(on_drop(&mut over, "test-chat"), paths, 1.0, 1.0);
    assert_eq!(calls.get(), 1);
    run(on_drop(&mut over, "test-tools"), paths, 1.0, 1.0);
    assert_eq!(calls.get(), 2);
    run(on_move(&mut over, "test-chat", true), paths, 1.0, 1.0);
    run(on_move(&mut over, "test-tools", true), paths, 1.0, 1.0);
    run(on_exit(&mut over), paths, 1.0, 1.0);
    assert_eq!(calls.get(), 4);
}

#[test]
fn leaving_the_window_leaves_the_view() {
    let mut over = None;
    on_move(&mut over, "chat", true);
    assert_eq!(on_exit(&mut over), [Step::Leave("chat".into())]);
    assert_eq!(on_exit(&mut over), []);
}
