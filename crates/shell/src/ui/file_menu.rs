//! The menu of a file or a folder of the tree: "Open In" with a menu of its own,
//! creating, the clipboard, renaming and removal, paths, and what extensions add.

use crate::events::EdEvent;
use crate::events::ShellEvent;
pub use crate::ui::fmenu::model::{ContribMenuItem, FileMenu};
use crate::ui::fmenu::{open_in, sections};
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use gpui::prelude::*;
use gpui::{AnyElement, div};
use smol::channel::Sender;
use std::sync::atomic::{AtomicU64, Ordering};

/// The way to the second menu may cross other rows: it closes only after this.
const CASCADE_CLOSE_DELAY_MS: u64 = 250;
/// Changes when the pointer is back on "Open In": the closing is called off.
static CASCADE_GEN: AtomicU64 = AtomicU64::new(0);

pub fn file_menu(
    menu: &FileMenu,
    contributed: &[ContribMenuItem],
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    let list = Menu::new("file-menu");
    let opens = tx.clone();
    let open_in_row = list
        .item("fm-openin", "Open In")
        .icon("external-link")
        .leads_on(menu.open_in)
        .on_hover(move |inside| {
            if inside {
                CASCADE_GEN.fetch_add(1, Ordering::Relaxed);
                let _ = opens.try_send(ShellEvent::Ed(EdEvent::FileMenuOpenIn(true)));
            }
        })
        .press_with(
            |_, _| {},
            |row| row.child(crate::probe::registry::probe_area(open_in::ROW)),
        );
    let closes = tx.clone();
    let mut rest = sections::builtin_items(list, tx, menu);
    rest.extend(sections::contributed_items(list, tx, menu, contributed));
    let rest = div()
        .id("file-menu-rest")
        .flex_shrink_0()
        .flex()
        .flex_col()
        .on_hover(move |inside: &bool, _, _| {
            if *inside {
                close_cascade(&closes);
            }
        })
        .children(rest);
    let rows = [open_in_row, list.rule(), rest.into_any_element()];
    let place = Place::pointer(menu.x, menu.y);
    div()
        .absolute()
        .child(list.sheet(place, 230.0, rows).selector("file-menu-root"))
        .children(menu.open_in.then(|| open_in::open_in(menu, tx)))
        .into_any_element()
}

fn close_cascade(tx: &Sender<ShellEvent>) {
    let mine = CASCADE_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    let tx = tx.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(CASCADE_CLOSE_DELAY_MS));
        if CASCADE_GEN.load(Ordering::Relaxed) == mine {
            let _ = tx.try_send(ShellEvent::Ed(EdEvent::FileMenuOpenIn(false)));
        }
    });
}

#[cfg(test)]
mod tests {
    use crate::ui::fmenu::model::{group_key, when_allows};

    #[test]
    fn when_literals() {
        let p = r"C:\dir\file.ts";
        assert!(when_allows("", p, true));
        assert!(when_allows("explorerResourceIsFolder", p, true));
        assert!(!when_allows("explorerResourceIsFolder", p, false));
        assert!(when_allows("!explorerResourceIsFolder", p, false));
        // Полный движок: сравнения по контексту узла работают
        // (небуквенный RHS — в кавычках, как в when-clause.ts)
        assert!(when_allows("resourceExtname == '.ts'", p, false));
        assert!(!when_allows("resourceExtname == '.js'", p, false));
        assert!(when_allows("resourceFilename =~ /file/", p, false));
        // Неизвестный ключ — fail-closed
        assert!(!when_allows("someUnknownKey", p, true));
    }

    #[test]
    fn group_order_navigation_first() {
        let mut v = vec![
            "2_workspace@1",
            "navigation@2",
            "1_modification",
            "navigation@1",
        ];
        v.sort_by_key(|g| group_key(g));
        assert_eq!(
            v,
            vec![
                "navigation@1",
                "navigation@2",
                "1_modification",
                "2_workspace@1"
            ]
        );
    }
}
