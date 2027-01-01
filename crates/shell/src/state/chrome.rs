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
                zen_wanted: self.zen_wanted(),
                zen_console: self.zen.console,
                switch_out: self.zen.switch.show(self.zen_wanted(), window, cx),
                layout_popover_open: self.layout_popover,
                style_open: self.style_window,
                tx: self.tx.clone(),
            },
            self.tabs_row(p, room.full(), zen, cx),
            window,
        )
        .into_any_element()
    }

    fn tabs_row(
        &self,
        p: &'static Palette,
        full: bool,
        zen: bool,
        cx: &gpui::Context<Self>,
    ) -> Option<AnyElement> {
        // No tabs and no "+" when no chat is open or pinned.
        self.visible_list()?
            .sessions
            .iter()
            .find(|s| s.open || s.pinned)?;
        // Prepaint runs after render. Keep a handle instead of copying the
        // layouts, open files and metadata of every chat on each frame.
        let view = cx.entity();
        let row = move |width: f32, window: &mut Window, cx: &gpui::App| {
            let root = view.read(cx);
            let Some(snapshot) = root.visible_list() else {
                return gpui::div().into_any_element();
            };
            let drag = root.chip_drag.as_ref().filter(|d| d.started);
            let tx = root.tx.clone();
            session_tabs(
                snapshot,
                &root.chip_order,
                drag.and_then(|d| d.over.as_deref()),
                drag.map(|d| d.src.as_str()),
                root.switching_to.as_deref(),
                width,
                root.tabs_overflow_open.is_some(),
                zen,
                root.session_select.store.waiting,
                move |x, y| {
                    let _ = tx.try_send(ShellEvent::ToggleTabsOverflow(x, y));
                },
                &root.tx,
                p,
                window,
            )
        };
        Some(crate::ui::titlebar_content::tabs_row(
            p,
            self.tx.clone(),
            full,
            row,
        ))
    }
}
