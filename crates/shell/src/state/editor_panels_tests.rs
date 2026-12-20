//! Контракт событий вкладок и единой модели групп редактора.
mod model {
    use super::super::*;
    use serde_json::json;
    #[test]
    fn host_audit_respawn_replaces_panel_generation_in_model_and_native_registry() {
        let _serial = crate::host::view_resolution::serial_test();
        let id = "audit-respawn-panel";
        let mut panels = Panels::default();
        for generation in ["old", "new"] {
            let owner = json!(["editor", "audit.extension", generation, id, false]).to_string();
            assert!(crate::host::webview_page::register_editor(id, &owner));
            panels.apply(
                "kamin:webview:create",
                &json!({"id":id,"owner":owner,"title":generation}),
            );
            assert_eq!(panels.tabs[0].owner, owner);
            assert_eq!(panels.tabs[0].title, generation);
            if generation == "old" {
                crate::host::webview_page::reset_editors();
                panels.apply("kamin:exthost:respawned", &serde_json::Value::Null);
                assert!(panels.tabs.is_empty());
            }
        }
        crate::host::webview_editor::close(id);
    }
    #[test]
    fn host_audit_editor_panel_placement_visibility_and_owner() {
        let mut p = Panels::default();
        let create = "kamin:webview:create";
        p.apply(create, &json!({"id":"a", "owner":"one", "title":"A", "viewColumn":1, "retainContextWhenHidden":true}));
        p.apply(
            create,
            &json!({"id":"b", "owner":"two", "title":"B", "viewColumn":-2, "preserveFocus":true}),
        );
        assert_eq!(
            p.tabs.iter().map(|p| p.column).collect::<Vec<_>>(),
            vec![1, 2]
        );
        assert_eq!(
            p.states(true),
            vec![("a".into(), true, true), ("b".into(), false, true)]
        );
        p.apply(
            "kamin:webview:reveal",
            &json!({"id":"b", "owner":"two", "viewColumn":1}),
        );
        assert_eq!(
            p.states(true),
            vec![("a".into(), false, false), ("b".into(), true, true)]
        );
        assert!(p.tabs[0].retained);
        p.apply("kamin:webview:dispose", &json!({"id":"b", "owner":"one"}));
        assert_eq!(p.tabs.len(), 2);
        p.apply("kamin:webview:dispose", &json!({"id":"b", "owner":"two"}));
        assert_eq!(p.states(true), vec![("a".into(), true, true)]);
        assert_eq!(p.states(false), vec![("a".into(), false, false)]);
    }
}

#[cfg(test)]
mod ws_route_tests {
    use crate::{host::ws_events::dispatch, host_link::ShellEvent};
    use serde_json::json;

    #[test]
    fn host_audit_editor_panel_ws_route_updates_tabs_and_html() {
        let _serial = crate::host::view_resolution::serial_test();
        let (tx, rx) = smol::channel::unbounded();
        let id = "host-audit-editor-ws";
        let owner = json!(["editor", "test.extension", "lifetime", id, false]).to_string();
        let mut panels = super::super::Panels::default();
        for (channel, value) in [
            (
                "kamin:webview:create",
                json!({"id":id,"owner":owner,"kind":"editor","title":"Preview","viewColumn":-2,"preserveFocus":true}),
            ),
            (
                "kamin:webview:html",
                json!({"id":id,"owner":owner,"document":"document-1","html":"<button id='reply'>Reply</button>"}),
            ),
            (
                "kamin:webview:title",
                json!({"id":id,"owner":owner,"title":"Updated"}),
            ),
        ] {
            dispatch(&tx, channel, &value);
            let ShellEvent::HostEvent(actual, payload) = rx.try_recv().unwrap() else {
                panic!("editor event was discarded")
            };
            assert_eq!(actual, channel);
            panels.apply(&actual, &payload);
        }
        assert_eq!(panels.tabs[0].title, "Updated");
        assert_eq!(panels.tabs[0].column, 2);
        assert_eq!(
            panels.selected.len(),
            2,
            "file and preview must both remain selected"
        );
        assert_eq!(panels.focused, Some(1));
        assert_eq!(panels.states(true), vec![(id.into(), false, true)]);
        assert_eq!(
            crate::host::webview_page::editor_owner(id),
            Some(owner.clone())
        );
        dispatch(
            &tx,
            "kamin:webview:dispose",
            &json!({"id":id,"owner":owner}),
        );
        let ShellEvent::HostEvent(channel, value) = rx.try_recv().unwrap() else {
            panic!("dispose was discarded")
        };
        panels.apply(&channel, &value);
        assert!(panels.tabs.is_empty());
        assert!(crate::host::webview_page::editor_owner(id).is_none());
    }
}
