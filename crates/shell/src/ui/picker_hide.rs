//! Tools picker header action: hide this panel.

use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::activity::PanelSlot;
use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;

/// "Hide panel" in the picker header: clears the same Layout flag as the
/// Layout menu entry of this slot. The sidebar has no Layout entry, so none.
pub(crate) fn hide_panel_button(
    slot: PanelSlot,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> Option<AnyElement> {
    crate::state::layout_flags::hide_flag(slot)?;
    let tx = tx.clone();
    let hover_bg = tint(rgba(p.text_primary), 0.10);
    let hover_fg = rgba(p.text_primary);
    Some(
        div()
            .id(SharedString::from(format!(
                "tool-picker-hide-{}",
                slot.as_str()
            )))
            .w(px(20.0))
            .h(px(20.0))
            .flex()
            .items_center()
            .justify_center()
            .rounded(px(m::RADIUS_SM))
            .text_color(rgba(p.text_muted))
            .cursor_pointer()
            .tooltip(crate::ui::tooltip::tooltip("Hide panel"))
            .hover(move |st| st.bg(hover_bg).text_color(hover_fg))
            .on_mouse_down(gpui::MouseButton::Left, move |_, _, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ShellEvent::HideSlotPanel(slot));
                let _ = tx.try_send(ShellEvent::CloseToolPicker);
            })
            .child(
                div().font_family("codicon").text_size(px(14.0)).child(
                    crate::ui::codicon_map::codicon_by_name("eye-closed").unwrap_or("\u{eae7}"),
                ),
            )
            .into_any_element(),
    )
}
