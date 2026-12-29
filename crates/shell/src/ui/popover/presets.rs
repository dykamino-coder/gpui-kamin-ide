//! The layouts kept under a name.

use super::menu::{Menu, icon_button};
use crate::host_link::ShellEvent;
use crate::ui::modal::{Modal, ModalAction};
use gpui::prelude::*;
use gpui::{AnyElement, div};
use smol::channel::Sender;

/// Saving, exporting and importing, then a row for every layout: a press applies
/// it, the right button renames it.
pub(crate) fn presets_section(list: Menu, tx: &Sender<ShellEvent>) -> Vec<AnyElement> {
    let act = |event: ShellEvent| {
        let tx = tx.clone();
        move |_: &mut gpui::Window, _: &mut gpui::App| {
            let _ = tx.try_send(event.clone());
        }
    };
    let row = |id: &'static str, icon: &str, label: &'static str, event| {
        list.item(id, label).icon(icon).press(act(event))
    };
    let mut rows = vec![
        list.heading("Layouts").into_any_element(),
        row(
            "lpp-save",
            "save",
            "Save current layout…",
            ShellEvent::OpenSaveLayoutPrompt,
        ),
        row(
            "lpp-export",
            "download",
            "Export current layout…",
            ShellEvent::ExportPresets,
        ),
        row(
            "lpp-import",
            "upload",
            "Import layout…",
            ShellEvent::ImportPresets,
        ),
    ];
    let presets = crate::layout_store::load_presets();
    if presets.is_empty() {
        rows.push(list.nothing("No saved layouts yet"));
    }
    for (i, preset) in presets.into_iter().enumerate() {
        let name = preset.name;
        let replace = ask(
            "Overwrite layout?",
            format!(
                "<b>{name}</b> will be replaced with the current layout. This cannot be undone."
            ),
            "Overwrite",
            ModalAction::OverwritePreset(name.clone()),
        );
        let remove = ask(
            "Delete layout?",
            format!("<b>{name}</b> will be removed. This cannot be undone."),
            "Delete",
            ModalAction::DeletePreset(name.clone()),
        );
        let button = |what: &str, icon: &str, hint, on, event| {
            icon_button(
                format!("lpp-{what}-{i}"),
                icon,
                hint,
                on,
                list.p,
                act(event),
            )
        };
        let export = ShellEvent::ExportPreset(name.clone());
        let usual = ShellEvent::SetDefaultLayoutPreset(name.clone());
        let (star, hint) = if preset.default {
            ("star-on", "Default on startup (click to unset)")
        } else {
            ("star", "Set as startup default")
        };
        let buttons = div()
            .flex_shrink_0()
            .flex()
            .gap(gpui::px(1.0))
            .child(button(
                "ow",
                "save-all",
                "Overwrite with the current layout",
                false,
                replace,
            ))
            .child(button(
                "exp",
                "download",
                "Export this layout to JSON",
                false,
                export,
            ))
            .child(button("star", star, hint, preset.default, usual))
            .child(button("del", "trash-2", "Delete layout", false, remove));
        let rename = act(ShellEvent::OpenRenamePresetPrompt(name.clone()));
        let item = list.item(format!("lpp-{i}"), name.clone());
        rows.push(item.icon("layout-panel-left").tail(buttons).press_with(
            act(ShellEvent::ApplyLayoutPreset(name)),
            |row| {
                let hint = "Apply this layout · right-click to rename";
                row.tooltip(crate::ui::tooltip::tooltip(hint))
                    .on_mouse_down(gpui::MouseButton::Right, move |_, window, cx| {
                        cx.stop_propagation();
                        rename(window, cx);
                    })
            },
        ));
    }
    rows
}

fn ask(
    title: &'static str,
    body: String,
    confirm: &'static str,
    action: ModalAction,
) -> ShellEvent {
    ShellEvent::OpenModal(Modal {
        title: title.into(),
        body: body.into(),
        confirm_label: confirm.into(),
        danger: true,
        ..Modal::of(action)
    })
}
