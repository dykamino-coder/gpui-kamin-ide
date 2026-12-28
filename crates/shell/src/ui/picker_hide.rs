//! Eye button of a panel header: hide the panel, or show it again.

use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::activity::PanelSlot;
use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;

/// The side of the button.
pub(crate) const EYE: f32 = 20.0;

/// The eye itself. A shown panel offers "Hide panel" (closed eye), a hidden
/// one "Show panel" (open eye); `on_click` sends the change.
fn eye_button(
    id: SharedString,
    shown: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
    on_click: impl Fn(&Sender<ShellEvent>) + 'static,
) -> AnyElement {
    let tx = tx.clone();
    let hover_bg = tint(rgba(p.text_primary), 0.10);
    let hover_fg = rgba(p.text_primary);
    let (name, fallback, tip) = if shown {
        ("eye-closed", "\u{eae7}", "Hide panel")
    } else {
        ("eye", "\u{ea70}", "Show panel")
    };
    div()
        .id(id)
        .size(px(EYE))
        .flex()
        .flex_shrink_0()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_SM))
        .text_color(rgba(p.text_muted))
        .cursor_pointer()
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .hover(move |st| st.bg(hover_bg).text_color(hover_fg))
        .on_mouse_down(gpui::MouseButton::Left, move |_, _, cx| {
            cx.stop_propagation();
            on_click(&tx);
        })
        .child(
            div()
                .font_family("codicon")
                .text_size(px(14.0))
                .child(crate::ui::codicon_map::codicon_by_name(name).unwrap_or(fallback)),
        )
        .into_any_element()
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
    let id = SharedString::from(format!("tool-picker-hide-{}", slot.as_str()));
    Some(eye_button(id, shown, tx, p, move |tx| {
        let _ = tx.try_send(ShellEvent::ToggleSlotPanel(slot));
        let _ = tx.try_send(ShellEvent::CloseToolPicker);
    }))
}

/// Eye in the file panel's Panel options menu: hides the file panel (the
/// "file" entry of the Layout menu) and closes the menu.
pub(crate) fn hide_file_panel_button(tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    eye_button("file-panel-hide".into(), true, tx, p, |tx| {
        let _ = tx.try_send(ShellEvent::ToggleLayoutFlag("file"));
        let _ = tx.try_send(ShellEvent::CloseToolPicker);
    })
}
