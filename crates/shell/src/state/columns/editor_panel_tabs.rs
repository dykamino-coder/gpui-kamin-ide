//! Вкладки панелей используют оформление, прокрутку и меню файловых вкладок.
use crate::state::{editor_panels::Selection, model::RootView};
use crate::ui::editor::{tab_chrome, tab_overflow_chrome};
use gpui::{AnyElement, Context, SharedString, Window, div, prelude::*, px};

impl RootView {
    pub(super) fn editor_panel_tabs(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        p: &'static kamin_theme::Palette,
    ) -> AnyElement {
        let active = self
            .ed
            .panels
            .focused
            .and_then(|c| self.ed.panels.selected.get(&c))
            .cloned();
        let mut entries = vec![(Selection::Files, "Files".to_string())];
        entries.extend(
            self.ed
                .panels
                .tabs
                .iter()
                .map(|t| (Selection::Panel(t.id.clone()), t.title.clone())),
        );
        if self.ed.panels.tabs_revealed != active {
            if let Some(i) = entries.iter().position(|(s, _)| Some(s) == active.as_ref()) {
                self.ed.panels.tabs_scroll.scroll_to_item(i);
            }
            self.ed.panels.tabs_revealed = active.clone();
        }
        let total: f32 = entries
            .iter()
            .map(|(_, title)| crate::ui::editor_tabs::tab_width(title, false, false, window) + 4.)
            .sum();
        let overflow = total > f32::from(self.ed.panels.tabs_scroll.bounds().size.width);
        let mut strip = tab_chrome::strip("editor-panel-tabs", &self.ed.panels.tabs_scroll);
        for (i, (selection, title)) in entries.iter().enumerate() {
            let group: SharedString = format!("editor-panel-tab-{i}").into();
            let selected = Some(selection) == active.as_ref();
            let target = selection.clone();
            let mut tab = tab_chrome::tab(group.clone(), selected, p)
                .tooltip(crate::ui::tooltip::tooltip(title.clone()))
                .child(
                    crate::ui::icon::codicon(if i == 0 { "\u{ea83}" } else { "\u{eb2f}" }, 14.0)
                        .flex_shrink_0(),
                )
                .child(tab_chrome::label(title.clone(), group.clone(), selected, p))
                .on_mouse_down(
                    gpui::MouseButton::Left,
                    cx.listener(move |this, _, _, cx| {
                        this.select_panel_tab(&target);
                        cx.notify();
                    }),
                );
            if let Selection::Panel(id) = selection {
                let close = id.clone();
                tab = tab.child(
                    tab_chrome::close(format!("editor-panel-close-{i}").into(), group, selected, p)
                        .tooltip(crate::ui::tooltip::tooltip("Close"))
                        .on_mouse_down(
                            gpui::MouseButton::Left,
                            cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                crate::host::webview_editor::close(&close);
                                this.ed.panels.remove(&close);
                                if let Some(c) = crate::host_link::client() {
                                    c.send("kamin:webview:closed", vec![serde_json::json!(close)]);
                                }
                                cx.notify();
                            }),
                        ),
                );
            }
            strip = strip.child(tab);
        }
        let mut bar = div()
            .flex()
            .items_center()
            .flex_shrink_0()
            .min_w(px(0.))
            .child(strip);
        if overflow {
            let mut button = tab_overflow_chrome::button("editor-panels-overflow".into(), p)
                .tooltip(crate::ui::tooltip::tooltip("More open panels"))
                .on_mouse_down(
                    gpui::MouseButton::Left,
                    cx.listener(|this, _, _, cx| {
                        cx.stop_propagation();
                        this.ed.panels.tabs_overflow_open = !this.ed.panels.tabs_overflow_open;
                        cx.notify();
                    }),
                );
            if self.ed.panels.tabs_overflow_open {
                let mut menu = tab_overflow_chrome::menu(
                    "editor-panels-menu".into(),
                    "editor-panels-overflow",
                    [
                        f32::from(window.viewport_size().width),
                        f32::from(window.viewport_size().height),
                    ],
                    p,
                );
                for (i, (target, title)) in entries.into_iter().enumerate() {
                    let selected = Some(&target) == active.as_ref();
                    menu = menu.child(
                        tab_overflow_chrome::item(
                            format!("editor-panel-menu-{i}").into(),
                            selected,
                            p,
                        )
                        .on_mouse_down(
                            gpui::MouseButton::Left,
                            cx.listener(move |this, _, _, cx| {
                                cx.stop_propagation();
                                this.select_panel_tab(&target);
                                this.ed.panels.tabs_overflow_open = false;
                                cx.notify();
                            }),
                        )
                        .child(crate::ui::icon::codicon(
                            if i == 0 { "\u{ea83}" } else { "\u{eb2f}" },
                            14.0,
                        ))
                        .child(
                            div()
                                .flex_1()
                                .min_w(px(0.))
                                .overflow_hidden()
                                .text_ellipsis()
                                .whitespace_nowrap()
                                .child(title),
                        ),
                    );
                }
                button = button.child(crate::ui::overlay_cover::window_overlay(menu, 60));
            }
            bar = bar.child(button);
        }
        bar.into_any_element()
    }

    fn select_panel_tab(&mut self, selection: &Selection) {
        match selection {
            Selection::Files => self.ed.panels.select_files(),
            Selection::Panel(id) => self.ed.panels.select(id, false),
        }
    }
}
