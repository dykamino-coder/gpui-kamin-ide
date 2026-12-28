//! Файлы в файловой колонке: их табы и открытый файл.

use crate::colors::rgba;
use crate::probe::registry::{bounds_of, probe_area};
use crate::state::model::RootView;
use crate::ui::editor_tabs::{base_name, editor_tabs_bar, tab_width};
use gpui::prelude::*;
use gpui::{AnyElement, Context, IntoElement, Window, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

impl RootView {
    /// The tabs of the open files. `shown`: one of them is on the screen, not a
    /// page of the browser.
    pub(crate) fn file_tabs(
        &mut self,
        window: &mut Window,
        p: &'static Palette,
        shown: bool,
    ) -> AnyElement {
        let tabs: Vec<(String, bool, bool)> = self
            .ed
            .editor_tabs
            .iter()
            .map(|t| (t.path.clone(), t.dirty, t.pinned))
            .collect();
        // Ширины табов меряем шейпером — переполнение стрипа должно
        // считаться по реальному тексту
        let widths: Vec<f32> = tabs
            .iter()
            .map(|(path, dirty, pinned)| tab_width(&base_name(path), *pinned, *dirty, window))
            .collect();
        let active = self.ed.editor_active.min(tabs.len().saturating_sub(1));
        let drag = self.ed.tab_drag.as_ref().filter(|d| d.started);
        let (over, src) = (drag.and_then(|d| d.over), drag.map(|d| d.src));
        div()
            .relative()
            .flex_1()
            .min_w(px(0.))
            .child(probe_area("file-tabs"))
            .child(editor_tabs_bar(
                &tabs,
                &widths,
                shown.then_some(active),
                over,
                src,
                bounds_of("file-tabs").map_or(f32::MAX, |[_, _, w, _]| w),
                self.ed.file_tabs_overflow_open,
                &self.ed.tabs_scroll,
                std::mem::take(&mut self.ed.tabs_reveal_active),
                &self.tx,
                p,
            ))
            .into_any_element()
    }

    pub(crate) fn file_top_editor(
        &mut self,
        cx: &mut Context<Self>,
        p: &'static Palette,
    ) -> AnyElement {
        let active = self.ed.editor_active.min(self.ed.editor_tabs.len() - 1);
        let tab = &self.ed.editor_tabs[active];
        let (input, path) = (tab.input.clone(), tab.path.clone());
        let (readonly, source) = (tab.base.is_none(), tab.revision());
        div()
            .flex()
            .flex_col()
            .flex_1()
            .min_w(px(0.))
            .min_h(px(0.))
            .relative()
            .child(probe_area("file-viewer-wrapper"))
            .bg(rgba(p.editor_bg))
            .rounded_b(px(m::panel_body_radius()))
            .overflow_hidden()
            .child(self.file_editor_body(&input, path, readonly, source, cx, p))
            .into_any_element()
    }
}
