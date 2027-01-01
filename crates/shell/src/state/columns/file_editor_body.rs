//! Тело редактора файла: sticky-scroll, breadcrumb, минимапа и скроллбар.

use crate::state::model::RootView;
use gpui::prelude::*;
use gpui::{Context, Entity, div, px};
use gpui_component::input::EditorState as CodeEditorState;
use kamin_metrics as m;
use kamin_theme::Palette;

impl RootView {
    /// `input` и `apath` берутся у активного таба ДО вызова: держать `&mut self`
    /// и ссылку внутрь `self.ed.editor_tabs` одновременно нельзя.
    pub(crate) fn file_editor_body(
        &mut self,
        input: &Entity<CodeEditorState>,
        apath: String,
        readonly: bool,
        (source, indent): ((gpui::EntityId, u64), gpui_component::input::TabSize),
        cx: &mut Context<Self>,
        p: &'static Palette,
    ) -> gpui::Div {
        // Sticky-scroll: первая видимая строка из scroll-оффсета
        // (vendored gpui-component: pub scroll_handle)
        let off_y = f32::from(input.read(cx).scroll_handle.offset().y);
        let first_visible = ((-off_y) / crate::ui::sticky_scroll::EDITOR_LINE_H)
            .floor()
            .max(0.0) as usize;
        let rows = self
            .ed
            .sticky_cache
            .rows(source, indent, input.read(cx).text(), first_visible);
        let lines = input.read(cx).text().len_lines(ropey::LineType::LF);
        let sticky = crate::ui::sticky_scroll::sticky_overlay(rows, lines, &apath, p, &self.tx);
        let read_error = self.ed.editor_errors.get(&apath).cloned();
        let reload = self
            .ed
            .editor_tabs
            .get(self.ed.editor_active)
            .and_then(|t| t.reload_error.clone().map(|reason| (reason, !t.dirty)));
        let preview = readonly && read_error.is_none();
        let panel = div()
            .flex()
            .flex_col()
            .flex_1()
            .min_h(px(0.))
            .pb(px(m::SPACE_2))
            .relative()
            .when_some(reload, |d, (reason, clean)| {
                d.child(crate::ui::reload_notice::strip(
                    reason,
                    clean,
                    apath.clone(),
                    p,
                    &self.tx,
                ))
            })
            .child(crate::ui::editor::crumb::crumb(
                &apath,
                self.workspace.as_deref(),
                preview,
                self.ed
                    .editor_tabs
                    .iter()
                    .any(|t| t.path == apath && t.dirty),
                &self.tx,
                p,
            ));
        if let Some(reason) = read_error {
            let card = crate::ui::pane::empty("circle-x", reason, None, p);
            return panel.child(div().flex_1().min_h(px(0.)).child(card));
        }
        panel.child(
            div()
                .flex()
                .flex_1()
                .min_h(px(0.))
                // Без `min_w: 0` ряд не сжимается ниже
                // min-content своих детей: минимапа и
                // скроллбар `flex_shrink_0`, а текстовая
                // колонка тянет ширину самой длинной
                // строки — карта редактора выезжала за
                // свою колонку вправо, в правую панель
                // (баг найден юзером)
                .min_w(px(0.))
                .overflow_hidden()
                .child(
                    div()
                        .relative()
                        .flex_1()
                        .min_w(px(0.))
                        .h_full()
                        .font_family("JetBrains Mono")
                        // Monaco fontSize 13 (оригинал);
                        // Input берёт кегль из окна
                        .text_size(px(m::EDITOR_FONT_SIZE))
                        .child(
                            // appearance(false): без рамки/
                            // фона компонента
                            // код-редактор — `Editor` над
                            // `EditorState`; он ставит моно-шрифт и
                            // кегль темы и строку 1.5em, поэтому кегль,
                            // семейство и строку задаём ему самому.
                            gpui_component::input::Editor::new(input)
                                .readonly(readonly || self.ed.owners.launching || self.pending_quit)
                                .h_full()
                                .appearance(false)
                                .font_family("JetBrains Mono")
                                .text_size(px(m::EDITOR_FONT_SIZE))
                                .line_height(px(m::EDITOR_LINE_HEIGHT))
                                .gutter_style(
                                    gpui_component::input::GutterStyle::default().with_gap(px(18.)),
                                )
                                // единственный скроллбар —
                                // наш, правее глиф-бара
                                .hide_scrollbar(),
                        )
                        .children(sticky),
                )
                // Порядок как в Zed: текст → глиф-бар
                // (минимапа) → скроллбар. Ничего не
                // накладывается: три колонки в ряд.
                .child(crate::ui::editor_minimap::minimap(
                    input,
                    self.ed
                        .editor_tabs
                        .iter()
                        .find(|t| t.path == apath)
                        .map(|t| &t.minimap),
                    p,
                ))
                .child(crate::ui::editor_minimap::scrollbar(
                    input,
                    {
                        // Диагностики активного файла для маркеров трека
                        // (ключ diags — путь в форме LSP-uri/пути; равняем
                        // сепараторы и регистр как Problems)
                        let norm = |s: &str| s.replace('\\', "/").to_lowercase();
                        let ap = norm(&apath);
                        let mut ms: Vec<(u32, u8)> = self
                            .diags
                            .iter()
                            .filter(|((_, uri), _)| norm(uri) == ap)
                            .flat_map(|(_, v)| v.iter().map(|d| (d.line, d.severity)))
                            .collect();
                        ms.sort_unstable();
                        ms.dedup();
                        ms.truncate(500);
                        ms
                    },
                    p,
                )),
        )
    }
}
