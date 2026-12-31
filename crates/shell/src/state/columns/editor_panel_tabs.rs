//! Вкладки панелей используют оформление, прокрутку и меню файловых вкладок.
use crate::state::{editor_panels::Selection, model::RootView};
use crate::ui::editor::{tab_chrome, tab_overflow_chrome};
use crate::ui::pane;
use crate::ui::popover::menu::Menu;
use gpui::{AnyElement, Context, SharedString, Window, div, prelude::*, px};

/// The icon of the files, which come first, and of a page.
fn sign(index: usize, side: f32, selected: bool, p: &kamin_theme::Palette) -> gpui::Svg {
    let name = if index == 0 { "folder-open" } else { "globe" };
    crate::ui::icon::ui_icon(name, side).text_color(crate::colors::rgba(if selected {
        p.text_primary
    } else {
        p.text_muted
    }))
}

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
            .map(|(_, title)| {
                crate::ui::editor_tabs::tab_width(title, false, false, window) + pane::TAB_GAP
            })
            .sum();
        let overflow = total > f32::from(self.ed.panels.tabs_scroll.bounds().size.width);
        let grounds = pane::tab_strip("editor-panels");
        let mut strip = tab_chrome::strip("editor-panel-tabs", &self.ed.panels.tabs_scroll);
        for (i, (selection, title)) in entries.iter().enumerate() {
            let group: SharedString = format!("editor-panel-tab-{i}").into();
            let selected = Some(selection) == active.as_ref();
            let target = selection.clone();
            let mut tab = pane::tab(group.clone(), grounds, selected, p)
                .tooltip(crate::ui::tooltip::tooltip(title.clone()))
                .child(sign(i, 16.0, selected, p))
                .child(pane::label(title.clone(), group.clone(), selected, p))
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
                    pane::close(
                        format!("editor-panel-close-{i}").into(),
                        group,
                        selected,
                        false,
                        p,
                    )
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
            .gap(px(4.0))
            .flex_1()
            .min_w(px(0.))
            .child(
                pane::tabs(grounds, strip)
                    .children(tab_chrome::fades(&self.ed.panels.tabs_scroll, p)),
            );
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
                let list = Menu::new("editor-panels-menu");
                let view = cx.entity();
                let rows = entries.into_iter().enumerate().map(|(i, (target, title))| {
                    let selected = Some(&target) == active.as_ref();
                    let id = format!("editor-panel-menu-{i}").into();
                    let view = view.clone();
                    tab_overflow_chrome::item(list, id, &title, selected)
                        .face(sign(i, 16.0, selected, list.p))
                        .press(move |_, cx| {
                            view.update(cx, |this, cx| {
                                this.select_panel_tab(&target);
                                this.ed.panels.tabs_overflow_open = false;
                                cx.notify();
                            });
                        })
                });
                let menu = tab_overflow_chrome::menu(list, "editor-panels-overflow", rows);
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
