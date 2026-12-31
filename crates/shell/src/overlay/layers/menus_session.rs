//! Меню новой сессии и переполнения табов.

use crate::host_link::ShellEvent;
use crate::root::RootView;

use crate::ui::overlay_cover::OverlayLayer;

pub(crate) fn add_menus_session(
    mut layer: OverlayLayer,
    r: &RootView,
    tx: &smol::channel::Sender<ShellEvent>,
) -> OverlayLayer {
    if let Some((nx, ny)) = r.new_session_menu {
        layer = layer.child(crate::ui::new_session_menu::new_session_menu(nx, ny, tx));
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
            &items,
            &r.sessions
                .as_ref()
                .map(crate::ui::session_tabs::TabNames::new)
                .unwrap_or_default(),
            ox,
            oy,
            tx,
        ));
    }
    layer
}
