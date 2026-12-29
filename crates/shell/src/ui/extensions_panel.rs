//! Extensions-панель (ExtensionsPanel 1:1): хедер «EXTENSIONS» + Install,
//! группы «Installed — N» / «Built-in — N», строка: иконка 26 (fallback
//! codicon-extensions) + имя + «version · status» + Enable/Disable-кнопка +
//! uninstall (не builtin). Disabled-строка приглушена 0.55.
//! (Реальные иконки расширений — data-URL с хоста — фаза расширений.)

pub use crate::ui::ext_row::ExtDesc;
use crate::ui::focus_ring::FocusRing;

use crate::events::CzEvent;
use crate::ui::activate::Activate;
use crate::ui::ext_row::{ROWS, ext_row, group_header};
use crate::ui::icon::ui_icon;
use crate::ui::pane;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;

/// Installs an extension from a file.
pub(crate) fn install(tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let (tx, raise) = (tx.clone(), rgba(p.bg_surface));
    div()
        .id("ext-install-vsix")
        .focus_ring("ext-install-vsix", 9.0, rgba(p.accent_primary))
        .flex()
        .flex_shrink_0()
        .items_center()
        .gap(px(7.0))
        .h(px(30.0))
        .px(px(m::SPACE_3))
        .rounded(px(9.0))
        .bg(rgba(p.raise))
        .text_size(px(m::FS_TAB))
        .text_color(rgba(p.text_primary))
        .cursor_pointer()
        .hover(move |s| s.bg(raise))
        .tooltip(crate::ui::tooltip::tooltip("Install from a .vsix archive"))
        .on_press(move |_, cx| {
            cx.stop_propagation();
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::InstallVsixPrompt));
        })
        .child(ui_icon("download", 14.0).text_color(rgba(p.text_secondary)))
        .child("Install")
        .into_any_element()
}

/// Тело Extensions-панели. None = загрузка. `alone`: whether the panel has no
/// other tools; none for the page of Customize, which has the head itself.
pub fn extensions_panel(
    alone: Option<bool>,
    exts: Option<&Vec<ExtDesc>>,
    icons: &std::collections::HashMap<String, Option<String>>,
    status: &str,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let Some(exts) = exts else {
        return div()
            .size_full()
            .flex()
            .items_center()
            .justify_center()
            .flex_col()
            .gap(px(m::SPACE_2))
            .text_color(rgba(p.text_muted))
            .text_size(px(m::FS_SM))
            // Вместо безмолвного «Loading…» — что именно делает загрузчик
            .child(status.to_string())
            .into_any_element();
    };
    let mut sorted: Vec<&ExtDesc> = exts.iter().collect();
    // `localeCompare` регистронезависим — байтовый `cmp` ставил «Zebra»
    // перед «apple»
    sorted.sort_by(|a, b| {
        a.display_name
            .to_lowercase()
            .cmp(&b.display_name.to_lowercase())
            .then_with(|| a.display_name.cmp(&b.display_name))
    });
    let installed: Vec<&ExtDesc> = sorted.iter().copied().filter(|e| !e.builtin).collect();
    let builtin: Vec<&ExtDesc> = sorted.iter().copied().filter(|e| e.builtin).collect();

    let header = alone.map(|alone| {
        pane::tool_head(alone, p)
            .child(pane::title("Extensions", p))
            .child(install(tx, p))
    });

    // Регион досье: корень панели расширений
    let mut first_row = Some(());
    let mut list = div()
        .relative()
        .child(crate::probe::registry::probe_area("extensions-panel"))
        .id("extensions-list")
        .flex()
        .flex_col()
        .flex_1()
        .min_h(px(0.))
        .overflow_y_scrollbar()
        .child(ROWS.ground());
    if sorted.is_empty() {
        list = list.child(
            div()
                .p(px(m::SPACE_3))
                .text_size(px(m::FS_SM))
                .text_color(rgba(p.text_muted))
                .child("No extensions installed."),
        );
    }
    if !installed.is_empty() {
        list = list.child(group_header("Installed", installed.len(), p));
        for e in &installed {
            // Регион досье — на ПЕРВОЙ строке списка
            let row = ext_row(e, icons.get(&e.id), tx, p);
            list = list.child(if first_row.take().is_some() {
                div()
                    .relative()
                    .child(crate::probe::registry::probe_area("extension-row"))
                    .child(row)
                    .into_any_element()
            } else {
                row
            });
        }
    }
    if !builtin.is_empty() {
        list = list.child(group_header("Built-in", builtin.len(), p));
        for e in &builtin {
            list = list.child(ext_row(e, icons.get(&e.id), tx, p));
        }
    }

    div()
        .id("extensions-panel")
        .flex()
        .flex_col()
        .size_full()
        .min_h(px(0.))
        .children(header)
        .child(list.child(ROWS.layer()))
        .into_any_element()
}
