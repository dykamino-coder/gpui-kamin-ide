//! QuickPick и выбор тула для слота.

use crate::host_link::ShellEvent;
use crate::root::RootView;

use crate::ui::overlay_cover::OverlayLayer;

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
pub(crate) fn add_pickers(
    mut layer: OverlayLayer,
    view: gpui::Entity<RootView>,
    r: &RootView,
    p: &'static kamin_theme::Palette,
    tx: &smol::channel::Sender<ShellEvent>,
    vw: f32,
    vh: f32,
    window: &mut gpui::Window,
    cx: &gpui::App,
) -> OverlayLayer {
    if let Some(qp) = r.quick_pick.as_ref() {
        let filter = r
            .qp_input
            .as_ref()
            .map(|i| i.read(cx).value().to_string())
            .unwrap_or_default();
        layer = layer.child(crate::ui::quick_pick::quick_pick(
            view,
            qp,
            r.qp_input.as_ref(),
            r.qp_input.as_ref().is_some_and(|inp| {
                gpui::Focusable::focus_handle(inp.read(cx), cx).is_focused(window)
            }),
            &filter,
            &r.sov.reveal,
            vw,
            vh,
            window.scale_factor(),
            tx,
            p,
        ));
    }

    if let Some((slot, x, y, up)) = r.tool_picker {
        layer = layer.child(crate::ui::tool_picker::tool_picker(
            slot,
            crate::slot_toggle::slot_shown(&r.layout, slot),
            x,
            y,
            up,
            &r.activity,
            tx,
            vw,
            vh,
            window,
            p,
        ));
    }
    if let Some((x, y)) = r.file_panel_menu {
        layer = layer.child(crate::ui::file_panel_menu::file_panel_menu(
            &r.layout.file_panel_mode,
            x,
            y,
            tx,
            vw,
            vh,
            p,
        ));
    }
    layer
}
