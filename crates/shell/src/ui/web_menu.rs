//! The menu of a web page in the look of the program. Its commands come from the
//! model of CEF (`web/context_menu.rs`).

use crate::host_link::ShellEvent;
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use gpui::prelude::*;

/// Состояние открытого меню страницы.
#[derive(Clone, Debug)]
pub struct WebMenuState {
    /// Вью, которому принадлежит меню (команда исполнится над ним).
    pub view: String,
    /// Пункты модели CEF: команда, подпись, доступность; `None` — разделитель.
    pub items: Vec<Option<(i32, String, bool)>>,
    /// Точка правого клика в ЛОГИЧЕСКИХ px окна.
    pub x: f32,
    pub y: f32,
}

pub fn web_menu(menu: &WebMenuState, tx: &smol::channel::Sender<ShellEvent>) -> gpui::AnyElement {
    let list = Menu::new("web-ctx-menu");
    let rows = menu.items.iter().enumerate().map(|(i, item)| {
        let Some((command, label, enabled)) = item else {
            return list.rule();
        };
        let (tx, view, command) = (tx.clone(), menu.view.clone(), *command);
        let row = list.item(format!("web-ctx-{i}"), label.clone());
        row.off(!enabled).press_with(
            move |_, _| {
                let _ = tx.try_send(ShellEvent::WebMenuCmd(view.clone(), command));
            },
            |row| row.debug_selector(move || format!("web-ctx-{i}")),
        )
    });
    let place = Place::pointer(menu.x, menu.y);
    list.sheet(place, 200.0, rows).into_any_element()
}
