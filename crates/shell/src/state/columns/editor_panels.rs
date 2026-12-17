//! Реальная редакторская группа GPUI: выбранная панель рисует свой CEF-документ.
use crate::state::model::RootView;
use gpui::{AnyElement, Context, IntoElement, div, prelude::*, px};
impl RootView {
    pub(crate) fn editor_panels_content(
        &mut self,
        files: AnyElement,
        window: &mut gpui::Window,
        cx: &mut Context<Self>,
        p: &'static kamin_theme::Palette,
    ) -> AnyElement {
        if self.ed.panels.tabs.is_empty() || self.layout.file_panel_mode == "web" {
            return files;
        }
        let strip = self.editor_panel_tabs(window, cx, p);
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
                            crate::host::webview_documents::has_html(&id),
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
            .min_w(px(0.))
            .child(strip)
            .child(div().flex_1().min_h(px(0.)).child(body))
            .into_any_element()
    }
}
