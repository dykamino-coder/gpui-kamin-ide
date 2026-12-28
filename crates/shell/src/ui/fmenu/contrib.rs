//! What extensions add to the menu of a file.

use crate::events::EdEvent;
use crate::events::ShellEvent;
use crate::ui::fmenu::model::{ContribMenuItem, FileMenu, group_key, when_allows};
use crate::ui::popover::menu::Menu;
use gpui::AnyElement;
use smol::channel::Sender;

/// A line stands before every group.
pub(crate) fn contributed_items(
    list: Menu,
    tx: &Sender<ShellEvent>,
    menu: &FileMenu,
    contributed: &[ContribMenuItem],
) -> Vec<AnyElement> {
    let mut visible: Vec<&ContribMenuItem> = contributed
        .iter()
        .filter(|c| when_allows(&c.when, &menu.path, menu.is_dir))
        .collect();
    visible.sort_by_key(|c| group_key(&c.group));
    let mut rows = Vec::new();
    let mut last_group: Option<String> = None;
    for (i, c) in visible.into_iter().enumerate() {
        let (group, _) = group_key(&c.group);
        if last_group.as_ref() != Some(&group) {
            rows.push(list.rule());
            last_group = Some(group);
        }
        let (tx, command) = (tx.clone(), c.command.clone());
        let arg = serde_json::json!({
            "$mid": 1, "scheme": "file",
            "fsPath": menu.path.replace('/', "\\"),
        });
        // Its label begins where the others do.
        let row = list
            .item(format!("fm-contrib-{i}"), c.label.clone())
            .face(gpui::div());
        rows.push(row.click(move |_, _| {
            let args = vec![
                serde_json::json!(command),
                arg.clone(),
                serde_json::json!([arg]),
            ];
            let _ = tx.try_send(ShellEvent::HostRpc("kamin:command:execute", args, None));
            let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
        }));
    }
    rows
}
