//! The strip with the session tabs at the top of the window.

use crate::host_link::ShellEvent;
use crate::state::consts::CHIP_W_RESERVE;
use crate::state::model::RootView;
use crate::ui::session_tabs::session_tabs;
use crate::ui::titlebar::{TitlebarState, titlebar};
use gpui::{AnyElement, IntoElement, Window};
use kamin_theme::Palette;

impl RootView {
    pub(crate) fn top_strip(
        &mut self,
        p: &'static Palette,
        window: &mut Window,
        viewport_w: f32,
    ) -> AnyElement {
        let zen = self.zen_shown();
        titlebar(
            p,
            TitlebarState {
                sidebar_visible: self.layout.sidebar_visible,
                sidebar_shown: !zen && (self.layout.sidebar_visible || self.cz.customize_open),
                zen,
                layout_popover_open: self.layout_popover,
                style_open: self.style_window,
                tx: self.tx.clone(),
            },
            match &self
                .visible_list()
                // Ноль открытых чипов → `SessionTabs` возвращает `null`
                // целиком: ни стрипа, ни «+», ни спейсера
                .filter(|snap| {
                    !crate::ui::session_tabs::ordered_chips(&snap.sessions, &self.chip_order)
                        .is_empty()
                }) {
                Some(snap) => Some({
                    // What the slot had in the last frame, less its margins,
                    // "+" and the place that moves the window.
                    let slot_w = crate::probe::registry::bounds_of("tabs-slot")
                        .map(|[_, _, w, _]| w - 16.0 - 38.0 - 24.0)
                        .unwrap_or(viewport_w - 780.0);
                    let tabs_w = slot_w.max(CHIP_W_RESERVE);
                    let tx = self.tx.clone();
                    session_tabs(
                        &snap.sessions,
                        snap.active_session_id.as_deref(),
                        &self.chip_order,
                        self.chip_drag
                            .as_ref()
                            .filter(|d| d.started)
                            .and_then(|d| d.over.as_deref()),
                        // .dndDragging: перетаскиваемый чип гасится до .4
                        self.chip_drag
                            .as_ref()
                            .filter(|d| d.started)
                            .map(|d| d.src.as_str()),
                        self.switching_to.as_deref(),
                        tabs_w,
                        self.tabs_overflow_open.is_some(),
                        self.session_select.store.waiting,
                        {
                            let tx = tx.clone();
                            move |x, y| {
                                let _ = tx.try_send(ShellEvent::ToggleTabsOverflow(x, y));
                            }
                        },
                        &tx,
                        p,
                    )
                }),
                None => None,
            },
            window,
        )
        .into_any_element()
    }
}
