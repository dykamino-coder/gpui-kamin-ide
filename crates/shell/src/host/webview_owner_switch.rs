//! Смена открытой папки: забываются и публикуются заново только ключи папки.
//! Вью окна (`"kaminScope": "window"`) не несут проекта в ключе, поэтому их
//! страница переживает смену папки, а данные папки она перечитывает сама.
use super::super::events::{ShellEvent, TermEvent};
use super::{OWNERS, ViewOwnerKey};
use smol::channel::Sender;

pub(in crate::host) fn workspace(root: Option<String>, tx: &Sender<ShellEvent>) {
    let first = {
        let mut owner = OWNERS.lock().unwrap();
        #[cfg(test)]
        super::trace(format_args!("workspace root={root:?} registry={owner:?}"));
        if owner.project.as_ref() == Some(&root) {
            return;
        }
        // Window views keep their page across the switch: only folder keys go.
        let old = owner
            .project
            .as_ref()
            .map(|project| {
                owner
                    .descriptors
                    .iter()
                    .filter(|(id, _)| !owner.window.contains(*id))
                    .map(|(id, (ext, path))| {
                        ViewOwnerKey(ext.clone(), path.clone(), id.clone(), project.clone())
                            .storage()
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let first = owner.project.is_none();
        for key in old {
            crate::host_link::view_resolution()
                .lock()
                .unwrap()
                .forget(&key);
            // Событие несёт прежний key: поздний forget не удаляет страницу нового проекта.
            let _ = tx.try_send(ShellEvent::Term(TermEvent::WebviewForgotten(key)));
        }
        owner.project = Some(root);
        first
    };
    // Publish all owners for routing, but only reconnect requested providers.
    refresh(tx, first);
    request_active(first);
}

pub(super) fn request_active(with_window: bool) {
    let ids: Vec<_> = {
        let owner = OWNERS.lock().unwrap();
        if owner.project.is_none() {
            return;
        }
        super::super::connect::open_views()
            .into_iter()
            .filter(|id| {
                owner.descriptors.contains_key(id) && (with_window || !owner.window.contains(id))
            })
            .collect()
    };
    if ids.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        if let Some(client) = crate::host_link::client() {
            for id in ids {
                super::super::connect::request_view(&client, &id);
            }
        }
    });
}

pub(super) fn refresh(tx: &Sender<ShellEvent>, with_window: bool) {
    let keys: Vec<_> = {
        let owner = OWNERS.lock().unwrap();
        owner
            .descriptors
            .iter()
            .filter(|(id, _)| with_window || !owner.window.contains(*id))
            .filter_map(|(id, (ext, path))| {
                let project = owner.project_of(id)?;
                Some(ViewOwnerKey(ext.clone(), path.clone(), id.clone(), project))
            })
            .collect()
    };
    for key in keys {
        super::super::connect::register_dynamic_webview(&key.2);
        let storage = key.storage();
        super::super::webview_state::bind_project(&storage, &key.1, serde_json::json!(key.3));
        super::super::webview_html::bootstrap(&storage, &key.1, tx);
    }
}

#[cfg(test)]
#[path = "webview_owner_switch_tests.rs"]
mod tests;
