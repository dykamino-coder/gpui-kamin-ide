//! The strip with the session tabs at the top of the window.

use crate::host_link::ShellEvent;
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
        cx: &gpui::Context<Self>,
    ) -> AnyElement {
        let zen = self.zen_shown();
        let sidebar = self.layout.sidebar_visible || self.cz.customize_open;
        let sidebar_shown = !zen && sidebar;
        // Only the tabs and the view switch may use the space Zen releases.
        let panels =
            crate::ui::titlebar::Room::new(viewport_w, sidebar.then(|| self.panel_widths().0));
        let room = if zen {
            crate::ui::titlebar::Room::new(viewport_w, None)
        } else {
            panels
        };
        titlebar(
            p,
            TitlebarState {
                sidebar_visible: self.layout.sidebar_visible,
                sidebar_shown,
                room,
                named_tools: panels.full(),
                zen,
                zen_console: self.zen.console,
                switch_width: self.zen.switch.show(zen, window, cx),
                layout_popover_open: self.layout_popover,
                style_open: self.style_window,
                tx: self.tx.clone(),
            },
            match &self
                .visible_list()
                // Ноль открытых чипов → `SessionTabs` возвращает `null`
                // целиком: ни стрипа, ни «+», ни спейсера
                .filter(|snap| snap.sessions.iter().any(|s| s.open || s.pinned))
            {
                Some(snap) => Some({
                    // What the slot had in the last frame, less its margins,
                    // "+" and the place that moves the window.
                    let slot_w = crate::probe::registry::bounds_of("tabs-slot")
                        .map(|[_, _, w, _]| w - 16.0 - 38.0 - 24.0)
                        .unwrap_or(viewport_w - 780.0);
                    let tabs_w = if room.full() { slot_w } else { 0.0 };
                    let tx = self.tx.clone();
                    session_tabs(
                        snap,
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
                        zen,
                        self.session_select.store.waiting,
                        {
                            let tx = tx.clone();
                            move |x, y| {
                                let _ = tx.try_send(ShellEvent::ToggleTabsOverflow(x, y));
                            }
                        },
                        &tx,
                        p,
                        window,
                    )
                }),
                None => None,
            },
            window,
        )
        .into_any_element()
    }
}
