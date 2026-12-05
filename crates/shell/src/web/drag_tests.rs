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
fn leaving_the_window_leaves_the_view() {
    let mut over = None;
    on_move(&mut over, "chat", true);
    assert_eq!(on_exit(&mut over), [Step::Leave("chat".into())]);
    assert_eq!(on_exit(&mut over), []);
}
