//! A window view keeps one key and its page across folder switches; a folder
//! view is still forgotten and re-keyed per folder.
use super::super::super::events::{ShellEvent, TermEvent};
use serde_json::json;

fn register(id: &str, project: Option<&str>, scope: Option<&str>) -> Option<String> {
    let mut payload = json!({"id":id,"provider":"switch-provider",
        "extensionId":"switch.owner","project":project});
    if let Some(scope) = scope {
        payload["scope"] = json!(scope);
    }
    super::super::identity(&payload, true)
}

fn forgotten(rx: &smol::channel::Receiver<ShellEvent>) -> Vec<String> {
    let mut keys = Vec::new();
    while let Ok(event) = rx.try_recv() {
        if let ShellEvent::Term(TermEvent::WebviewForgotten(key)) = event {
            keys.push(key);
        }
    }
    keys
}

#[test]
fn window_view_keeps_its_key_and_page_across_folder_switches() {
    let _serial = crate::host::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    super::workspace(Some("switch-A".into()), &tx);
    let chat = register("switch-chat", None, Some("window")).expect("window view registers");
    let form = register("switch-form", Some("switch-A"), None).expect("folder view registers");
    assert_eq!(super::super::key("switch-chat"), chat);
    forgotten(&rx);

    super::workspace(Some("switch-B".into()), &tx);
    let gone = forgotten(&rx);
    assert!(
        gone.contains(&form),
        "the folder view of A is forgotten: {gone:?}"
    );
    assert!(
        !gone.contains(&chat),
        "the window view is not forgotten: {gone:?}"
    );
    assert_eq!(
        super::super::key("switch-chat"),
        chat,
        "one key in every folder"
    );
    assert_ne!(
        super::super::key("switch-form"),
        form,
        "a folder view is keyed by folder"
    );

    // Its events stay accepted under any folder, never with a folder of their own.
    assert_eq!(
        register("switch-chat", None, Some("window")),
        Some(chat.clone())
    );
    assert_eq!(
        register("switch-chat", Some("switch-B"), Some("window")),
        None
    );
    assert!(register("switch-form", Some("switch-A"), None).is_none());

    super::workspace(Some("switch-A".into()), &tx);
    assert!(!forgotten(&rx).contains(&chat));
    assert_eq!(super::super::key("switch-chat"), chat);
    super::super::revoke("switch.owner", "switch-provider", "switch-chat");
    super::super::revoke("switch.owner", "switch-provider", "switch-form");
}

#[test]
fn a_view_registered_without_window_scope_is_a_folder_view_again() {
    let _serial = crate::host::view_resolution::serial_test();
    let (tx, rx) = smol::channel::unbounded();
    super::workspace(Some("rescope-A".into()), &tx);
    let window = register("rescope-view", None, Some("window")).unwrap();
    let folder = register("rescope-view", Some("rescope-A"), None).unwrap();
    assert_ne!(window, folder);
    forgotten(&rx);
    super::workspace(Some("rescope-B".into()), &tx);
    assert!(forgotten(&rx).contains(&folder));
    super::super::revoke("switch.owner", "switch-provider", "rescope-view");
}
