//! Строка палитры команд.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::palette_filter::CommandItem;
use crate::ui::pick_row::{Place, pick_row};
use crate::ui::popover::menu::Menu;
use crate::ui::row_reveal::RowReveal;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use smol::channel::Sender;

pub(crate) fn command_row(
    list: Menu,
    c: &CommandItem,
    index: usize,
    active: bool,
    reveal: &RowReveal,
    tx: &Sender<ShellEvent>,
) -> AnyElement {
    let quiet = rgba(list.p.glass.ink_3);
    let id = c.id.clone();
    let group = (c.category.as_ref()).map(|name| {
        div()
            .flex_shrink_0()
            .text_color(quiet)
            .child(format!("{name}: "))
    });
    // A long title goes on in a second line.
    let title = div()
        .flex()
        .flex_1()
        .min_w(px(0.))
        .children(group)
        .child(div().min_w(px(0.)).child(c.title.clone()));
    let at = Place {
        list,
        index,
        active,
        reveal,
    };
    pick_row(at, &c.id, tx, move |tx| {
        let _ = tx.try_send(ShellEvent::RunCommand(id.clone()));
    })
    .child(title)
    .child(
        div()
            .min_w(px(0.))
            .max_w(gpui::relative(0.5))
            .truncate()
            .font_family("JetBrains Mono")
            .text_size(px(11.0))
            .text_color(quiet)
            .child(c.id.clone()),
    )
    .into_any_element()
}
