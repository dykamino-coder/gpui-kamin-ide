//! Реальная редакторская группа GPUI: выбранная панель рисует свой CEF-документ.
use crate::state::model::RootView;
use gpui::{AnyElement, Context, IntoElement, div, prelude::*, px};
impl RootView {
    pub(crate) fn editor_panels_content(
        &mut self,
        files: AnyElement,
        cx: &mut Context<Self>,
        p: &'static kamin_theme::Palette,
    ) -> AnyElement {
        if self.ed.panels.tabs.is_empty() || self.layout.file_panel_mode == "web" {
            return files;
        }
        let mut strip = div().flex().gap(px(8.)).flex_shrink_0().child(
            div()
                .id("editor-files")
                .cursor_pointer()
                .child("Files")
                .on_click(cx.listener(|this, _, _, cx| {
                    this.ed.panels.select_files();
                    cx.notify();
                })),
        );
        for panel in self.ed.panels.tabs.clone() {
            let id = panel.id.clone();
            let close = id.clone();
            strip = strip.child(
                div()
                    .id(format!("panel-tab-{id}"))
                    .flex()
                    .gap(px(6.))
                    .child(
                        div()
                            .id(format!("panel-select-{id}"))
                            .cursor_pointer()
                            .child(panel.title)
                            .on_click(cx.listener(move |this, _, _, cx| {
                                this.ed.panels.select(&id, false);
                                cx.notify();
                            })),
                    )
                    .child(
                        div()
                            .id(format!("panel-close-{close}"))
                            .cursor_pointer()
                            .child("×")
                            .on_click(cx.listener(move |this, _, _, cx| {
                                crate::host::webview_editor::close(&close);
                                this.ed.panels.remove(&close);
                                if let Some(c) = crate::host_link::client() {
                                    c.send("kamin:webview:closed", vec![serde_json::json!(close)]);
                                }
                                cx.notify();
                            })),
                    ),
            );
        }
        let body = {
            let mut groups = div().flex().size_full().min_h(px(0.));
            let mut files = Some(files);
            for (column, selected) in self.ed.panels.selected.clone() {
                let content = match selected {
                    crate::state::editor_panels::Selection::Files => files.take().unwrap(),
                    crate::state::editor_panels::Selection::Panel(id) => {
                        crate::ui::webview_body::webview_body_dyn(
                            id.clone(),
                            true,
                            (
                                "Panel",
                                crate::ui::panel_placeholder::SlotIcon::CenterBottom,
                            ),
                            None,
                            &self.tx,
                            p,
                        )
                        .into_any_element()
                    }
                };
                groups = groups.child(
                    div()
                        .flex_1()
                        .min_w(px(0.))
                        .h_full()
                        .capture_any_mouse_down(cx.listener(move |this, _, _, cx| {
                            this.ed.panels.focused = Some(column);
                            cx.notify();
                        }))
                        .child(content),
                );
            }
            groups.into_any_element()
        };
        div()
            .flex()
            .flex_col()
            .size_full()
            .min_h(px(0.))
            .child(strip)
            .child(div().flex_1().min_h(px(0.)).child(body))
            .into_any_element()
    }
}
