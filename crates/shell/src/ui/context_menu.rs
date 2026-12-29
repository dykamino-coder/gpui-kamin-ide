//! The menu of a chat: its colour, name, pin, sleep and removal. A press beside
//! it or Escape closes it (`state::popovers`).

pub use crate::ui::ctxmenu::colors::resolve_session_color;
use crate::ui::ctxmenu::items::{colors, rpc_then_close};
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use gpui::{AnyElement, prelude::*};
use serde_json::json;
use smol::channel::Sender;

use crate::host_link::ShellEvent;
use crate::ui::modal::{Modal, ModalAction};

/// Снимок сессии для меню (не держим ссылку на снапшот).
#[derive(Clone)]
pub struct SessionMenuData {
    pub id: String,
    pub name: String,
    pub open: bool,
    pub pinned: bool,
    pub color: Option<String>,
}

/// Открытое меню: данные + позиция клика.
#[derive(Clone)]
pub struct SessionMenu {
    pub data: SessionMenuData,
    pub x: f32,
    pub y: f32,
}

pub fn session_menu(menu: &SessionMenu, has_unpinned: bool, tx: &Sender<ShellEvent>) -> AnyElement {
    let s = &menu.data;
    let list = Menu::new("session-menu");
    let call = |method: &'static str, args: Vec<serde_json::Value>| {
        let tx = tx.clone();
        move |_: &mut gpui::Window, _: &mut gpui::App| rpc_then_close(&tx, method, args.clone())
    };
    let mut rows = vec![colors(s, tx, list.p), list.rule()];
    rows.push(list.item("mi-rename", "Rename").icon("square-pen").press({
        let (tx, id) = (tx.clone(), s.id.clone());
        move |_, _| {
            let _ = tx.try_send(ShellEvent::CloseSessionMenu);
            let _ = tx.try_send(ShellEvent::BeginRename(id.clone()));
        }
    }));
    if s.open {
        let args = vec![json!("claude-bridge.regenerateTitle"), json!(s.id)];
        let row = list.item("mi-autorename", "Auto-rename from chat");
        rows.push(
            row.icon("sparkles")
                .press(call("kamin:command:execute", args)),
        );
    }
    let pin = if s.pinned {
        "Unpin from top bar"
    } else {
        "Pin to top bar"
    };
    let args = vec![json!(s.id), json!(!s.pinned)];
    let row = list.item("mi-pin", pin).icon("pin");
    rows.push(row.press(call("kamin:sessions:setPinned", args)));
    if s.open {
        let row = list.item("mi-deact", "Deactivate (free memory)");
        let act = call("kamin:sessions:deactivate", vec![json!(s.id)]);
        rows.push(row.icon("power").press(act));
    }
    if s.open || s.pinned {
        let row = list
            .item("mi-close-unpinned", "Close all unpinned")
            .icon("x")
            .off(!has_unpinned);
        rows.push(row.press(call("kamin:sessions:closeUnpinned", vec![])));
    }
    rows.push(list.rule());
    let row = list.item("mi-del", "Delete").red().icon("trash-2");
    rows.push(row.press({
        let (tx, id, name) = (tx.clone(), s.id.clone(), s.name.clone());
        move |_, _| {
            let _ = tx.try_send(ShellEvent::CloseSessionMenu);
            let body =
                format!("Session <strong>{name}</strong> will be removed. This cannot be undone.");
            let _ = tx.try_send(ShellEvent::OpenModal(Modal {
                title: "Delete session?".into(),
                body: body.into(),
                confirm_label: "Delete".into(),
                danger: true,
                ..Modal::of(ModalAction::DeleteSession(id.clone()))
            }));
        }
    }));
    let place = Place::pointer(menu.x, menu.y);
    list.sheet(place, 270.0, rows).into_any_element()
}
