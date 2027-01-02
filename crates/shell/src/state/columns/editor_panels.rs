//! Реальная редакторская группа GPUI: выбранная панель рисует свой CEF-документ.
use crate::state::model::RootView;
use crate::ui::webview_body::page_place;
use gpui::{AnyElement, Context, IntoElement, div, prelude::*, px};
impl RootView {
    pub(crate) fn editor_groups(
        &mut self,
        files: AnyElement,
        cx: &mut Context<Self>,
        p: &'static kamin_theme::Palette,
    ) -> AnyElement {
        let mut groups = div().flex().size_full().min_h(px(0.));
        let mut files = Some(files);
        for (column, selected) in self.ed.panels.selected.clone() {
            let content = match selected {
                crate::state::editor_panels::Selection::Files => files.take().unwrap(),
                crate::state::editor_panels::Selection::Panel(id) => {
                    let has_html = crate::host::webview_documents::has_html(&id);
                    let body = crate::ui::webview_body::webview_body_dyn(
                        id.clone(),
                        true,
                        has_html,
                        (
                            "Panel",
                            crate::ui::panel_placeholder::SlotIcon::CenterBottom,
                        ),
                        None,
                        &self.tx,
                        p,
                    );
                    let cover = self.page_overlay(&id, has_html, p, cx);
                    div()
                        .relative()
                        .size_full()
                        .when(has_html || crate::web::unavailable().is_some(), |el| {
                            el.child(page_place(body, cover.is_some()))
                        })
                        .children(cover)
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
    }
}
