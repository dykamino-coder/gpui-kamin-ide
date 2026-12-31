//! The shells the "+" of a terminal offers, and which of them is the usual one.

use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use crate::ui::popover::menu::{Menu, icon_button};
use crate::ui::popover::place::Place;
use crate::ui::popover::sheet::Sheet;
use smol::channel::Sender;

pub(crate) fn shell_menu(default_shell: Option<&str>, tx: &Sender<ShellEvent>) -> Sheet {
    let list = Menu::new("term-shell-menu");
    let send = |event: TermEvent| {
        let tx = tx.clone();
        move |_: &mut gpui::Window, _: &mut gpui::App| {
            let _ = tx.try_send(ShellEvent::Term(event.clone()));
        }
    };
    let mut rows = Vec::new();
    for shell in crate::term::profiles() {
        let usual = default_shell == Some(shell.id.as_str());
        let sign = crate::ui::codicon_map::codicon_by_name(shell.icon).unwrap_or("\u{ea85}");
        let sign = crate::ui::icon::codicon_str(sign, 16.0);
        let row = list
            .item(format!("term-prof-{}", shell.id), shell.label.clone())
            .face(sign);
        let row = if usual { row.note("Default") } else { row };
        let hint = if usual {
            "Default shell"
        } else {
            "Set as default"
        };
        let star = icon_button(
            format!("term-star-{}", shell.id),
            if usual { "star-on" } else { "star" },
            hint,
            usual,
            list.p,
            send(TermEvent::TermSetDefaultShell(shell.id.clone())),
        );
        rows.push(
            row.tail(star)
                .press(send(TermEvent::TermNew(shell.id.clone()))),
        );
    }
    if rows.is_empty() {
        rows.push(list.nothing("No shells discovered"));
    }
    let place = Place::below("term-add-btn", [0.0, 0.0, 30.0, 30.0]);
    list.sheet(place, 240.0, rows)
}
