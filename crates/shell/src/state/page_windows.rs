//! Между запросом показа и первым кадром окно не меняется. Таймеры одноразовые,
//! ввод достаётся только верхней странице и возвращается прежнему владельцу.
use super::{model::RootView, page_modal::Pages};
use crate::{host::webview_editor, web};
use gpui::{Context, Window};
use std::time::Duration;

#[derive(Default)]
pub(super) struct PageWindows {
    pub queue: Pages,
    preparing: Option<(String, gpui::Task<()>)>,
    escape: Option<gpui::Task<()>>,
    active: Option<String>,
    back: Option<gpui::FocusHandle>,
    keyboard: Option<String>,
}

impl PageWindows {
    pub fn clear(&mut self) {
        self.queue = Pages::default();
        self.preparing = None;
        self.escape = None;
    }
    pub fn open(&self) -> bool {
        self.active.is_some()
    }
}

impl RootView {
    pub(super) fn prepare_pages(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let state = &mut self.page_windows;
        let front = state.queue.front().map(str::to_owned);
        if let Some(old) = state.active.as_ref()
            && (Some(old) != front.as_ref() || self.modal.is_some())
        {
            if let Some(page) = state.queue.pages.get_mut(old) {
                page.escaping = false;
                webview_editor::view_state(old, false, false, 1);
            }
            if self.web_menu.as_ref().is_some_and(|m| m.view == *old) {
                self.web_menu = None;
                web::set_menu_open(false);
            }
            state.active = None;
            state.escape = None;
            if let Some(back) = state.back.take() {
                window.focus(&back, cx);
            }
            self.pending_keyboard_view = state.keyboard.take();
        }
        let vp = window.viewport_size();
        for (id, page) in &state.queue.pages {
            if page.size.is_none() {
                web::modal::prepare(id, page.fit(vp.width.into(), vp.height.into()), window);
            }
        }
        let Some(id) = front.filter(|_| self.modal.is_none()) else {
            state.preparing = None;
            return;
        };
        let page = state.queue.pages.get_mut(&id).unwrap();
        let size = page.fit(vp.width.into(), vp.height.into());
        if state.active.is_some() {
            if self.pending_keyboard_view.is_some() {
                self.pending_keyboard_view = Some(id);
            }
            self.pending_focus_step = None;
            return;
        }
        if !web::modal::prepare(&id, size, window) {
            if state
                .preparing
                .as_ref()
                .is_none_or(|(owner, _)| owner != &page.owner)
            {
                let owner = page.owner.clone();
                let timer = cx.background_executor().timer(Duration::from_secs(8));
                state.preparing = Some((
                    owner.clone(),
                    cx.spawn(async move |view, cx| {
                        timer.await;
                        let _ = view.update(cx, |root, cx| root.dismiss_page(&owner, true, cx));
                    }),
                ));
            }
            return;
        }
        state.preparing = None;
        state.back = window.focused(cx);
        state.keyboard = self
            .pending_keyboard_view
            .take()
            .or_else(web::modal::keyboard_view);
        if self.web_menu.take().is_some() {
            web::set_menu_open(false);
        }
        state.active = Some(id.clone());
        self.pending_keyboard_view = Some(id.clone());
        self.pending_focus_step = None;
        webview_editor::view_state(&id, true, true, 1);
    }

    pub(super) fn page_layer(
        &self,
        layer: crate::ui::overlay_cover::OverlayLayer,
        w: f32,
        h: f32,
    ) -> crate::ui::overlay_cover::OverlayLayer {
        let state = &self.page_windows;
        let Some(id) = &state.active else {
            return layer;
        };
        let Some(page) = state.queue.pages.get(id) else {
            return layer;
        };
        let layer = layer.child(crate::ui::page_modal::dialog(
            id.clone(),
            page.owner.clone(),
            page.fit(w, h),
            page.force,
            self.theme.on_glass(),
            self.tx.clone(),
        ));
        // Меню самой страницы (например, по выделению команды) стоит
        // над ней и забирает первое Escape, как в обычной странице.
        if let Some(menu) = self.web_menu.as_ref().filter(|m| m.view == *id) {
            layer.child(crate::ui::web_menu::web_menu(menu, &self.tx))
        } else {
            layer
        }
    }

    pub(super) fn page_key(&mut self, key: &str, cx: &mut Context<Self>) -> bool {
        let state = &mut self.page_windows;
        let Some(id) = &state.active else {
            return false;
        };
        if key == "escape"
            && !web::menu_open()
            && let Some(page) = state.queue.pages.get_mut(id)
            && !page.escaping
        {
            page.escaping = true;
            let owner = page.owner.clone();
            let timer = cx.background_executor().timer(Duration::from_secs(1));
            state.escape = Some(cx.spawn(async move |view, cx| {
                timer.await;
                let _ = view.update(cx, |root, cx| root.answer_escape(&owner, false, cx));
            }));
        }
        true
    }

    pub(super) fn answer_escape(&mut self, owner: &str, handled: bool, cx: &mut Context<Self>) {
        let state = &mut self.page_windows;
        if let Some(id) = &state.active
            && let Some(page) = state.queue.pages.get_mut(id)
            && page.owner == owner
            && page.escaping
        {
            page.escaping = false;
            state.escape = None;
            if !handled {
                self.dismiss_page(owner, false, cx);
            }
        }
    }

    pub(super) fn dismiss_page(&mut self, owner: &str, force: bool, cx: &mut Context<Self>) {
        let state = &mut self.page_windows;
        let Some(id) = state.queue.front().map(str::to_owned) else {
            return;
        };
        let page = state.queue.pages.get_mut(&id).unwrap();
        if page.owner != owner {
            return;
        }
        if page.dismiss(force) {
            state.queue.remove(&id);
            if crate::host::webview_page::editor_owner(&id).as_deref() == Some(owner) {
                webview_editor::close(&id);
                if let Some(c) = crate::host_link::client() {
                    c.send("kamin:webview:closed", vec![serde_json::json!(id)]);
                }
            }
            self.sync_web_visibility();
        } else {
            self.pending_keyboard_view = Some(id);
        }
        cx.notify();
    }
}
