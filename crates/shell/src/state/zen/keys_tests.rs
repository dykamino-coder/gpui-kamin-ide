//! Whose page takes the keys in the Zen mode.

use crate::events::ZenEvent;
use crate::host::webview_documents::chat_view_of;
use crate::root::RootView;
use crate::web::held;
use gpui::{AppContext as _, TestAppContext};

/// The page of `a` has said that its chat is there, and is gone. The person
/// types, and presses the chat again before the next page exists.
#[gpui::test]
fn a_page_that_is_gone_takes_no_keys_whatever_it_said_before(cx: &mut TestAppContext) {
    let (tx, _rx) = smol::channel::unbounded();
    let root = cx.new(|cx| RootView::initial_state(tx, cx));
    root.update(cx, |root, cx| {
        let view = chat_view_of("a");
        root.zen.there.insert(view.clone(), (1, 1));
        root.zen_front("a");
        held::type_in(&view, "x");
        root.change_zen(ZenEvent::Pick("a".into()), cx);
        assert_eq!(held::waiting(), "x");
        assert_eq!(root.zen.typing.as_deref(), Some("a"));
        root.change_zen(ZenEvent::Stands(view, 1), cx);
        root.zen.forget_dead_pages();
        assert!(root.zen.there.is_empty(), "no page, nobody stands there");
    });
}
