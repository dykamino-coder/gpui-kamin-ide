//! Контекст кадра: что посчитано ДО сборки дерева и нужно ниже по коду.

use crate::state::model::RootView;
use gpui::{Context, Window};
use kamin_theme::Palette;

/// Значения кадра, от которых зависит сборка колонок.
pub(crate) struct FrameCtx {
    pub p: &'static Palette,
    pub log_filter_focused: bool,
    pub design_input_focused: bool,
    pub viewport_w: f32,
    pub viewport_h: f32,
    pub sidebar_w: f32,
    pub file_w: f32,
    pub right_w: f32,
    pub main_split: f32,
    pub file_bottom_px: f32,
    pub has_active: bool,
    pub no_sessions: bool,
}

impl RootView {
    pub(crate) fn frame_ctx(&mut self, window: &mut Window, cx: &mut Context<Self>) -> FrameCtx {
        self.keep_one_popover();
        let p = self.theme.on_panel();
        // `:focus-within` у поля поиска логов — панели окна не видят
        let log_filter_focused =
            self.cz.log_filter_input.as_ref().is_some_and(|inp| {
                gpui::Focusable::focus_handle(inp.read(cx), cx).is_focused(window)
            });
        // `.input:focus { border-color: accent-primary }` семпла Design
        let design_input_focused =
            self.cz.design_input.as_ref().is_some_and(|inp| {
                gpui::Focusable::focus_handle(inp.read(cx), cx).is_focused(window)
            });
        let menu = self.web_menu.is_some();
        self.prepare_pages(window, cx);
        if menu && self.web_menu.is_none() {
            self.retain_opening();
        }
        self.frame_focus(window, cx);
        self.frame_overlay();
        self.frame_webviews();
        crate::web::diag_views::sample_ui(
            &self.webviews_alive,
            &self.view_resolve_tries,
            &self.view_resolve_start,
        );
        self.frame_editor_open(window, cx);
        let active_path = self
            .ed
            .editor_tabs
            .get(self.ed.editor_active)
            .map(|t| t.path.clone());
        if active_path != self.tree_synced_path {
            self.tree_synced_path = active_path.clone();
            if let Some(path) = active_path {
                self.select_tree_path(&path, cx);
            }
        }
        // Внешние изменения (watcher): reload чистых табов новым содержимым
        self.frame_editor_reload(window, cx);
        // Видимость wv2-child'ов: невидимые в layout — set_visible(false),
        self.frame_panels(window, cx);
        // Inline-rename: лениво создать фокусируемый инпут (seed = имя сессии)
        self.frame_inputs(window, cx);
        let crate::state::metrics::Metrics {
            viewport_w,
            viewport_h,
            sidebar_w,
            file_w,
            right_w,
            main_split,
            file_bottom_px,
        } = self.frame_metrics(window);
        // остальные панели живут как обычно — 1:1 ContributedContainerBody
        let has_active = self
            .sessions
            .as_ref()
            .and_then(|s| s.active_session_id.as_deref())
            .is_some();
        // Нет НИ ОДНОЙ открытой сессии → показываем только сайдбар и welcome:
        // File/Right/Main-Bottom несут исключительно сессионное содержимое
        // (файлы, консоль, todos), и без сессии они пустые. Тумблеры видимости
        // не меняем — раскладка вернётся при открытии сессии
        // (`AppLayout.tsx:51,69,72,73`).
        let no_sessions = !self.cz.customize_open
            && self
                .sessions
                .as_ref()
                .is_none_or(|s| !s.sessions.iter().any(|x| x.open));
        FrameCtx {
            p,
            log_filter_focused,
            design_input_focused,
            viewport_w,
            viewport_h,
            sidebar_w,
            file_w,
            right_w,
            main_split,
            file_bottom_px,
            has_active,
            no_sessions,
        }
    }
}
