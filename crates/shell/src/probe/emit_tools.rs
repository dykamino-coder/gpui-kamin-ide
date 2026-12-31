//! Ветка probe-эмита: панели, терминал, файловые операции и меню.
//! Разбор аргументов — как в `probe_emit`.

use crate::events::CzEvent;
use crate::events::EdEvent;
use crate::events::StyleEvent;
use crate::events::TermEvent;
use crate::events::TreeEvent;
use crate::host_link::ShellEvent;
use serde_json::Value;

pub(crate) fn emit_tools(kind: &str, req: &Value, sid: String, name: String) -> Option<ShellEvent> {
    Some(match kind {
        // {"cmd":"emit","kind":"pinTool","name":"mainBottom","id":"terminal"}
        "pinTool" => {
            use crate::activity::PanelSlot;
            let slot = PanelSlot::ALL
                .into_iter()
                .find(|s| s.as_str() == name)
                .unwrap_or(PanelSlot::MainBottom);
            ShellEvent::PinTool(slot, sid)
        }
        // {"cmd":"emit","kind":"termWrite","name":"dir\r"} — байты в PTY
        "termWrite" => ShellEvent::Term(TermEvent::TermInput(name)),
        // {"cmd":"emit","kind":"termScroll","line":10} — скролл вьюпорта
        "termScroll" => ShellEvent::Term(TermEvent::TermScroll(
            req.get("line").and_then(Value::as_i64).unwrap_or(5) as i32,
        )),
        "termMenu" => ShellEvent::Term(TermEvent::ToggleTermMenu),
        // {"cmd":"emit","kind":"quickPick","dir":true(=canPickMany),"line":N}
        // — дев-пик; N дополнительных пунктов проверяют потолок панели
        "quickPick" => ShellEvent::QuickPickShow(
            0,
            {
                let mut items = serde_json::json!([
                    {"label": "First option", "description": "desc one"},
                    {"label": "Second option", "picked": true},
                    {"label": "Group", "kind": -1},
                    {"label": "Third option", "detail": "with detail"},
                ]);
                let extra = req
                    .get("line")
                    .and_then(Value::as_u64)
                    .unwrap_or(0)
                    .min(500);
                if let Some(list) = items.as_array_mut() {
                    list.extend(
                        (1..=extra)
                            .map(|i| serde_json::json!({"label": format!("Extra option {i}")})),
                    );
                }
                items
            },
            serde_json::json!({
                "title": "Probe Quick Pick",
                "placeHolder": "Filter options…",
                "canPickMany": req.get("dir").and_then(Value::as_bool).unwrap_or(false),
            }),
        ),
        // fs-операции для live-верификации undo-стека
        "fsCopy" => ShellEvent::Ed(EdEvent::FsCopy(vec![name])),
        "fsPaste" => ShellEvent::Ed(EdEvent::FsPaste(name)),
        "fsDelete" => ShellEvent::Ed(EdEvent::FsDelete(name)),
        "fsUndo" => ShellEvent::Ed(EdEvent::UndoFsOp),
        // {"cmd":"emit","kind":"selectNode","name":"C:\path","ctrl":true} —
        // селект узла дерева (Ctrl синтетически не инъектируется)
        // {"cmd":"emit","kind":"newSessionMenu","x":..,"y":..}
        "newSessionMenu" => ShellEvent::ToggleNewSessionMenu(
            req.get("x").and_then(Value::as_f64).unwrap_or(900.0) as f32,
            req.get("y").and_then(Value::as_f64).unwrap_or(20.0) as f32,
        ),
        "selectNode" => ShellEvent::Tree(TreeEvent::SelectTreeNode(
            name,
            req.get("ctrl").and_then(Value::as_bool).unwrap_or(false),
            req.get("shift").and_then(Value::as_bool).unwrap_or(false),
        )),
        // {"cmd":"emit","kind":"pinTab","line":2} — pin/unpin файл-таба
        "pinTab" => ShellEvent::Ed(EdEvent::TogglePinEditorTab(
            req.get("line").and_then(Value::as_u64).unwrap_or(0) as usize,
        )),
        // {"cmd":"emit","kind":"tabMenu","line":0,"name":"C:/path","x":..,"y":..}
        "tabMenu" => ShellEvent::Ed(EdEvent::OpenEditorTabMenu(
            req.get("line").and_then(Value::as_u64).unwrap_or(0) as usize,
            name,
            req.get("x").and_then(Value::as_f64).unwrap_or(600.0) as f32,
            req.get("y").and_then(Value::as_f64).unwrap_or(120.0) as f32,
        )),
        // {"cmd":"emit","kind":"termNew","name":"cmd"} — новый шелл по профилю
        "termNew" => ShellEvent::Term(TermEvent::TermNew(name)),
        // {"cmd":"emit","kind":"layoutFlag","name":"main"} — тумблер панели
        "layoutFlag" => ShellEvent::ToggleLayoutFlag(match name.as_str() {
            "mainBottom" => "mainBottom",
            "file" => "file",
            "fileTop" => "fileTop",
            "fileBottom" => "fileBottom",
            "right" => "right",
            "rightTop" => "rightTop",
            "rightBottom" => "rightBottom",
            _ => "main",
        }),
        "layoutPopover" => ShellEvent::ToggleLayoutPopover,
        "appearance" => ShellEvent::ToggleStyleWindow,
        // {"cmd":"emit","kind":"wear","id":"<theme>"}; also "wearIcons",
        // "allThemes" with "dir", "picture" with "name" and "x"/"y" for blur
        // and depth.
        "wear" => ShellEvent::Style(StyleEvent::Wear(sid)),
        "wearIcons" => ShellEvent::Style(StyleEvent::WearIcons(sid)),
        "allThemes" => ShellEvent::Style(StyleEvent::AllThemes(
            req.get("dir").and_then(Value::as_bool).unwrap_or(true),
        )),
        // {"cmd":"emit","kind":"islands","dir":false} joins the panels.
        "islands" => ShellEvent::Style(StyleEvent::Islands(
            req.get("dir").and_then(Value::as_bool).unwrap_or(true),
        )),
        // Missing x restores the system size. Probe previews never write settings.
        "interfaceSize" => ShellEvent::Style(StyleEvent::InterfaceSize(
            req.get("x")
                .and_then(Value::as_u64)
                .and_then(|v| u16::try_from(v).ok()),
            false,
        )),
        // {"cmd":"emit","kind":"panelOpacity","x":60}
        "panelOpacity" => ShellEvent::Style(StyleEvent::Panels(
            req.get("x").and_then(Value::as_f64).unwrap_or(90.0) as f32,
            true,
        )),
        "picture" => {
            let part = |key: &str, other: f32| {
                (req.get(key).and_then(Value::as_f64)).map_or(other, |v| v as f32)
            };
            let own = crate::backdrop::Look::default();
            // Other kinds than a photo by their own name.
            let kind: Option<crate::backdrop::Kind> =
                serde_json::from_value(serde_json::json!(name)).ok();
            let look = crate::backdrop::Look {
                kind: kind.unwrap_or(crate::backdrop::Kind::Photo),
                photo: if kind.is_some() {
                    own.photo.clone()
                } else {
                    name
                },
                blur: part("x", own.blur),
                depth: part("y", own.depth),
                ..own
            };
            ShellEvent::Style(StyleEvent::Picture(look, true))
        }
        "customizePanel" => ShellEvent::Cz(CzEvent::SetCustomizePanel(
            crate::ui::customize::PANELS
                .iter()
                .find(|(id, _, _)| *id == name)
                .map(|(id, _, _)| *id)
                .unwrap_or("settings"),
        )),
        // {"cmd":"emit","kind":"toolPicker","name":"mainBottom","x":..,"y":..}
        "toolPicker" => {
            use crate::activity::PanelSlot;
            let slot = PanelSlot::ALL
                .into_iter()
                .find(|s| s.as_str() == name)
                .unwrap_or(PanelSlot::MainBottom);
            ShellEvent::OpenToolPicker(
                slot,
                req.get("x").and_then(Value::as_f64).unwrap_or(600.0) as f32,
                req.get("y").and_then(Value::as_f64).unwrap_or(700.0) as f32,
                true,
            )
        }
        _ => return None,
    })
}
