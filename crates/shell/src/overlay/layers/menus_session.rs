//! Меню новой сессии и переполнения табов.

use crate::host_link::ShellEvent;
use crate::root::RootView;

use crate::ui::overlay_cover::OverlayLayer;

pub(crate) fn add_menus_session(
    mut layer: OverlayLayer,
    r: &RootView,
    p: &'static kamin_theme::Palette,
    tx: &smol::channel::Sender<ShellEvent>,
    vw: f32,
    vh: f32,
    _window: &mut gpui::Window,
) -> OverlayLayer {
    if let Some((nx, ny)) = r.new_session_menu {
        layer = layer.child(crate::ui::new_session_menu::new_session_menu(
            nx, ny, vw, vh, tx, p,
        ));
    }

    if let Some((ox, oy)) = r.tabs_overflow_open {
        // Оверфлоу-дропдаун табов сессий (ВСЕ поповеры — в overlay)
        let ids = crate::ui::session_tabs::overflow_hidden_ids()
            .lock()
            .unwrap()
            .clone();
        let items: Vec<kamin_model::Session> = r
            .sessions
            .as_ref()
            .map(|snap| {
                ids.iter()
                    .filter_map(|id| snap.sessions.iter().find(|s| &s.id == id).cloned())
                    .collect()
            })
            .unwrap_or_default();
        layer = layer.child(crate::ui::session_tabs::tabs_overflow_menu(
            &items, ox, oy, vw, vh, tx, p,
        ));
    }
    layer
}
