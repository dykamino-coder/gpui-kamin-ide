//! Shared decoding of commands, menus and shortcuts from a registry snapshot.
use crate::ui::file_menu::ContribMenuItem;
use serde_json::Value;
use std::collections::HashMap;

pub(super) fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

/// Borrow the labels so a status refresh need not build the command palette.
pub(super) fn commands(snap: &Value) -> impl Iterator<Item = (&str, &str, Option<&str>)> {
    rows(&snap["commands"]).iter().filter_map(|item| {
        Some((
            item["id"].as_str()?,
            item["title"].as_str()?,
            item["category"].as_str(),
        ))
    })
}

pub(super) fn command_when(item: &Value) -> Option<(String, String)> {
    Some((
        item["command"].as_str()?.into(),
        item["when"].as_str().unwrap_or_default().into(),
    ))
}

pub(super) fn explorer_menu(snap: &Value) -> Vec<ContribMenuItem> {
    let titles: HashMap<_, _> = commands(snap).map(|(id, title, _)| (id, title)).collect();
    rows(&snap["menus"]["explorer/context"])
        .iter()
        .filter_map(|item| {
            let (command, when) = command_when(item)?;
            Some(ContribMenuItem {
                label: titles
                    .get(command.as_str())
                    .copied()
                    .unwrap_or(&command)
                    .into(),
                command,
                group: item["group"].as_str().unwrap_or_default().into(),
                when,
            })
        })
        .collect()
}

pub(super) fn keybindings(snap: &Value) -> Vec<(String, String, String)> {
    rows(&snap["keybindings"])
        .iter()
        .filter_map(|item| {
            let key = item["key"].as_str()?;
            let (command, when) = command_when(item)?;
            Some((key.into(), command, when))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn invalid_rows_do_not_hide_valid_commands_or_change_the_raw_count() {
        let snap = json!({
            "commands": [{"id":"open","title":"Old"}, {"title":"No id"},
                         {"id":"open","title":"Open","category":"File"}],
            "menus": {"explorer/context":[{"command":"open","group":"file","when":"ready"},
                                           {"command":false}, {"command":"unknown","when":1}]},
            "keybindings":[{"key":"k"}, {"key":"f","command":"open"}]
        });
        assert_eq!(rows(&snap["commands"]).len(), 3);
        assert_eq!(
            commands(&snap).collect::<Vec<_>>(),
            [("open", "Old", None), ("open", "Open", Some("File"))]
        );
        let menu = explorer_menu(&snap);
        assert_eq!(menu.len(), 2);
        assert_eq!(menu[0].label, "Open");
        assert_eq!(menu[0].group, "file");
        assert_eq!(menu[0].when, "ready");
        assert_eq!(menu[1].label, "unknown");
        assert_eq!(menu[1].when, "");
        assert_eq!(
            keybindings(&snap),
            [("f".into(), "open".into(), String::new())]
        );
        assert!(explorer_menu(&json!({"menus": 3})).is_empty());
    }
}
