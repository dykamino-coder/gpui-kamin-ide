//! Запросы дерева: листинг ФС, декорации, contributed-деревья.

use crate::events::CzEvent;
pub use crate::events::ShellEvent;
use crate::events::TreeEvent;
use crate::host_link::client;
use crate::ui::file_list::DirEntry;
use serde_json::Value;
use smol::channel::Sender;

/// Листинг директории — читаем ФС НАПРЯМУЮ (нативный Rust-шелл, доступ к диску
/// есть). Не RPC к Node-хосту: тот голодает под индексатором (Q5) → «Loading»
/// минутами; std::fs::read_dir мгновенен (как worktree-скан Zed). Ленивый —
/// только раскрытая папка. Ответ прилетит ShellEvent::Tree(TreeEvent::DirListing).
pub fn request_list_dir(tx: Sender<ShellEvent>, dir: String) {
    std::thread::spawn(move || {
        let mut entries = match std::fs::read_dir(&dir) {
            Ok(rd) => rd
                .filter_map(Result::ok)
                .map(|e| {
                    let kind = e.file_type().ok();
                    // A link or a junction is what it leads to.
                    let linked = kind.is_some_and(|t| t.is_symlink());
                    DirEntry {
                        name: e.file_name().to_string_lossy().into_owned(),
                        is_dir: kind.is_some_and(|t| t.is_dir()) || linked && e.path().is_dir(),
                        linked,
                    }
                })
                .collect::<Vec<_>>(),
            Err(e) => {
                eprintln!("read_dir {dir} failed: {e}");
                Vec::new()
            }
        };
        entries.sort_by_cached_key(|entry| (!entry.is_dir, entry.name.to_lowercase()));
        let _ = tx.try_send(ShellEvent::Tree(TreeEvent::DirListing(dir, entries)));
    });
}

/// Decorations asked for in one request: enough to make the round trips cheap,
/// few enough for the first of a large folder to show at once.
const DECORATIONS_AT_ONCE: usize = 256;

/// Фоновый pull file-decorations (kamin:fileDecoration:get) → DecoSet.
pub fn request_decorations(tx: Sender<ShellEvent>, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    std::thread::spawn(move || {
        let Some(client) = client() else { return };
        for paths in paths.chunks(DECORATIONS_AT_ONCE) {
            let asked = client.request("kamin:fileDecoration:get", vec![serde_json::json!(paths)]);
            let Ok(Value::Array(found)) = asked else {
                continue;
            };
            let batch = paths.iter().cloned().zip(found).collect();
            let _ = tx.try_send(ShellEvent::Tree(TreeEvent::DecoSet(batch)));
        }
    });
}

/// Фоновый нечёткий поиск файла (kamin:index:findFile) → QuickOpenResults.
pub fn request_find_file(tx: Sender<ShellEvent>, query: String, generation: u64) {
    std::thread::spawn(move || {
        let Some(client) = client() else { return };
        let Ok(v) = client.request("kamin:index:findFile", vec![serde_json::json!(query)]) else {
            return;
        };
        let hits = v
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|h| {
                        Some(crate::ui::quick_open::FileHit {
                            rel: h.get("rel")?.as_str()?.to_string(),
                            abs: h.get("abs")?.as_str()?.to_string(),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        let _ = tx.try_send(ShellEvent::QuickOpenResults(generation, hits));
    });
}

/// Дети уровня contributed-дерева. `parent` пустой = корень.
pub fn request_tree_children(tx: Sender<ShellEvent>, view: String, parent: String) {
    std::thread::spawn(move || {
        let Some(client) = client() else { return };
        let arg_parent = if parent.is_empty() {
            Value::Null
        } else {
            serde_json::json!(parent)
        };
        let nodes = client
            .request(
                "kamin:tree:getChildren",
                vec![serde_json::json!(view), arg_parent],
            )
            .ok()
            .and_then(|v| {
                v.as_array().map(|arr| {
                    arr.iter()
                        .filter_map(crate::ui::contributed_tree::TreeNodeDto::from_value)
                        .collect::<Vec<_>>()
                })
            })
            .unwrap_or_default();
        let _ = tx.try_send(ShellEvent::Tree(TreeEvent::TreeChildren {
            view,
            parent,
            nodes,
        }));
    });
}

/// Иконка расширения (`kamin:extensions:icon` → data-URL или null).
/// Кэш держит RootView: один запрос на id, как `iconCache` оригинала.
pub fn request_extension_icon(tx: Sender<ShellEvent>, id: String) {
    std::thread::spawn(move || {
        let Some(client) = client() else { return };
        let url = client
            .request("kamin:extensions:icon", vec![serde_json::json!(id)])
            .ok()
            .and_then(|v| v.as_str().map(str::to_string));
        let _ = tx.try_send(ShellEvent::Cz(CzEvent::ExtensionIcon(id, url)));
    });
}

/// Есть ли у вью DnD-контроллер (`treeHasDnd`): бродкаст `kamin:tree:dnd`
/// уходит в момент регистрации, то есть ДО того, как мы подписались.
pub fn request_tree_dnd(tx: Sender<ShellEvent>, view: String) {
    std::thread::spawn(move || {
        let Some(client) = client() else { return };
        let Ok(v) = client.request("kamin:tree:hasDnd", vec![serde_json::json!(view)]) else {
            return;
        };
        if v.as_bool() == Some(true) {
            let _ = tx.try_send(ShellEvent::Tree(TreeEvent::TreeDnd {
                view,
                enabled: true,
            }));
        }
    });
}

/// Мета вью (`createTreeView`: title/description/badge/message).
pub fn request_tree_meta(tx: Sender<ShellEvent>, view: String) {
    std::thread::spawn(move || {
        let Some(client) = client() else { return };
        let Ok(v) = client.request("kamin:tree:getMeta", vec![serde_json::json!(view)]) else {
            return;
        };
        let meta = crate::ui::contributed_tree::TreeMeta::from_value(&v);
        if !meta.is_empty() {
            let _ = tx.try_send(ShellEvent::Tree(TreeEvent::TreeMetaSet { view, meta }));
        }
    });
}

/// Репорты провайдеру: раскрытие/выделение/чекбокс (fire-and-forget).
pub fn report_tree(method: &'static str, args: Vec<Value>) {
    crate::host::rpc::fire(method, args);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listing_sends_immediate_children_in_display_order() {
        let root = crate::test_temp::dir("directory-listing");
        std::fs::create_dir_all(root.join("Zoo/nested")).unwrap();
        std::fs::create_dir(root.join("alpha")).unwrap();
        std::fs::write(root.join("Б.txt"), []).unwrap();
        std::fs::write(root.join("а.txt"), []).unwrap();

        let (tx, rx) = smol::channel::bounded(1);
        let path = root.to_string_lossy().into_owned();
        request_list_dir(tx, path.clone());
        let ShellEvent::Tree(TreeEvent::DirListing(dir, entries)) = rx.recv_blocking().unwrap()
        else {
            panic!("expected directory listing");
        };
        assert_eq!(dir, path);
        let rows: Vec<_> = entries
            .iter()
            .map(|e| (e.name.as_str(), e.is_dir))
            .collect();
        assert_eq!(
            rows,
            [
                ("alpha", true),
                ("Zoo", true),
                ("а.txt", false),
                ("Б.txt", false)
            ]
        );
    }

    #[cfg(windows)]
    #[test]
    fn a_junction_is_listed_as_the_folder_it_leads_to() {
        use std::os::windows::process::CommandExt;
        let root = crate::test_temp::dir("directory-junction");
        std::fs::create_dir_all(root.join("list")).unwrap();
        for (link, target) in [("alive", "target"), ("dangling", "gone")] {
            std::fs::create_dir(root.join(target)).unwrap();
            let status = std::process::Command::new("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(root.join("list").join(link))
                .arg(root.join(target))
                .creation_flags(0x0800_0000)
                .status()
                .unwrap();
            assert!(status.success());
        }
        std::fs::remove_dir(root.join("gone")).unwrap();
        let (tx, rx) = smol::channel::bounded(1);
        request_list_dir(tx, root.join("list").to_string_lossy().into_owned());
        let ShellEvent::Tree(TreeEvent::DirListing(_, entries)) = rx.recv_blocking().unwrap()
        else {
            panic!("expected directory listing");
        };
        let rows: Vec<_> = entries
            .iter()
            .map(|e| (e.name.as_str(), e.is_dir, e.linked))
            .collect();
        assert_eq!(rows, [("alive", true, true), ("dangling", false, true)]);
    }
}
