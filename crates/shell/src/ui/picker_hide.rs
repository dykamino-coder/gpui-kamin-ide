//! Eye button of a panel header: hide the panel, or show it again.

use gpui::AnyElement;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::activity::PanelSlot;
use crate::host_link::ShellEvent;
use crate::ui::popover::menu::icon_button;

/// The eye itself. A shown panel offers "Hide panel" (closed eye), a hidden
/// one "Show panel" (open eye); `on_click` sends the change.
fn eye_button(
    id: &str,
    shown: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
    on_click: impl Fn(&Sender<ShellEvent>) + 'static,
) -> AnyElement {
    let tx = tx.clone();
    let (icon, hint) = if shown {
        ("eye-off", "Hide panel")
    } else {
        ("eye", "Show panel")
    };
    icon_button(id.to_string(), icon, hint, false, p, move |_, _| {
        on_click(&tx)
    })
}

/// Eye in the Tools picker header: toggles the panel of this slot through the
/// same Layout flags as the Layout menu, so a hidden panel opens from here too.
pub(crate) fn hide_panel_button(
    slot: PanelSlot,
    shown: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> Option<AnyElement> {
    crate::layout_visibility::hide_flag(slot)?;
    let id = format!("tool-picker-hide-{}", slot.as_str());
    Some(eye_button(&id, shown, tx, p, move |tx| {
        let _ = tx.try_send(ShellEvent::ToggleSlotPanel(slot));
        let _ = tx.try_send(ShellEvent::CloseToolPicker);
    }))
}

/// Eye in the file panel's Panel options menu: hides the file block (the
/// "File" entry of the Layout menu) and closes the menu.
pub(crate) fn hide_file_panel_button(tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    eye_button("file-panel-hide", true, tx, p, |tx| {
        let _ = tx.try_send(ShellEvent::ToggleFileCard);
        let _ = tx.try_send(ShellEvent::CloseToolPicker);
    })
}
