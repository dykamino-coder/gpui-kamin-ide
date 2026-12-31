use super::*;

#[test]
fn a_wheel_past_the_top_keeps_the_first_chats_in_view() {
    let zen = Zen::default();
    // The scroll handle still has the raw wheel delta when we choose the pages.
    zen.scroll.set_offset(point(px(0.), px(1200.)));
    zen.scroll_within(800.);
    assert_eq!(zen.scrolled(), 0.);
}

#[test]
fn a_wheel_turned_past_the_end_leaves_the_canvas_at_its_end() {
    let zen = Zen::default();
    zen.scroll_to(900.0);
    zen.scroll_within(280.0);
    assert_eq!(zen.scrolled(), 280.0);
    zen.scroll_within(500.0);
    assert_eq!(zen.scrolled(), 280.0, "within it stays where it is");
    zen.scroll_within(0.0);
    assert_eq!(zen.scrolled(), 0.0, "all chats fit");
}

#[gpui::test]
fn a_start_in_the_mode_does_not_show_the_panels_first(cx: &mut gpui::TestAppContext) {
    use gpui::AppContext as _;
    cx.update(gpui_component::init);
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    root.update(cx, |root, cx| {
        root.zen.on = true;
        assert!(root.zen_shown(), "the list of the chats is on its way");
        root.session_list_error("slow start");
        assert!(!root.zen_shown(), "the list says why it waits");
        let none = serde_json::json!({ "projects": [], "sessions": [] });
        root.apply(ShellEvent::Sessions(none), cx);
        assert!(!root.zen_shown(), "there is no chat to show");
    });
}
