//! The strip with the session tabs at the top of the window.

use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use crate::ui::session_tabs::session_tabs;
use crate::ui::titlebar::{TitlebarState, titlebar};
use gpui::{AnyElement, IntoElement, Window};
use kamin_model::SessionsSnapshot;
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
            self.tabs_row(p, room.full(), zen),
            window,
        )
        .into_any_element()
    }

    /// The tabs are laid out for the room this frame leaves them, so what they
    /// show is taken along.
    fn tabs_row(&self, p: &'static Palette, full: bool, zen: bool) -> Option<AnyElement> {
        // Ноль открытых чипов → `SessionTabs` возвращает `null`
        // целиком: ни стрипа, ни «+», ни спейсера
        let shown = shown_in_strip(self.visible_list()?)?;
        let order = self.chip_order.clone();
        // .dndDragging: перетаскиваемый чип гасится до .4
        let drag = self.chip_drag.as_ref().filter(|d| d.started);
        let (src, over) = (
            drag.map(|d| d.src.clone()),
            drag.and_then(|d| d.over.clone()),
        );
        let switching = self.switching_to.clone();
        let overflow_open = self.tabs_overflow_open.is_some();
        let waiting = self.session_select.store.waiting;
        let tx = self.tx.clone();
        let row = move |width: f32, window: &mut Window| {
            let toggle = tx.clone();
            session_tabs(
                &shown,
                &order,
                over.as_deref(),
                src.as_deref(),
                switching.as_deref(),
                width,
                overflow_open,
                zen,
                waiting,
                move |x, y| {
                    let _ = toggle.try_send(ShellEvent::ToggleTabsOverflow(x, y));
                },
                &tx,
                p,
                window,
            )
        };
        let tx = self.tx.clone();
        Some(crate::ui::titlebar_content::tabs_row(p, tx, full, row))
    }
}

/// The chats of the strip and their folders, without the rest of the list.
fn shown_in_strip(all: &SessionsSnapshot) -> Option<SessionsSnapshot> {
    let sessions: Vec<_> = (all.sessions.iter())
        .filter(|chat| chat.open || chat.pinned)
        .cloned()
        .collect();
    let of_one = |id: &String| sessions.iter().any(|chat| chat.project_id == *id);
    let projects = (all.projects.iter().filter(|project| of_one(&project.id)))
        .cloned()
        .collect();
    (!sessions.is_empty()).then(|| SessionsSnapshot {
        projects,
        sessions,
        active_session_id: all.active_session_id.clone(),
        bridge_imported: all.bridge_imported,
    })
}
