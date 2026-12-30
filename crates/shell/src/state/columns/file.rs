//! Файловая колонка: блок файлов (редактор или веб-режим) и нижняя карта.
//! Они скрываются независимо; оставшаяся карта занимает всю высоту.

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::probe::registry::probe_area;
use crate::root::DragKind;
use crate::state::model::RootView;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::pane;
use crate::ui::webview_body::gap_wrap;
use gpui::prelude::*;
use gpui::{AnyElement, Context, IntoElement, Window, div, px};
use kamin_theme::Palette;

impl RootView {
    pub(crate) fn file_column(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        p: &'static Palette,
        file_bottom_px: f32,
    ) -> AnyElement {
        // Скрытая карта не строится, а сплиттер есть только между двумя
        let top_on = self.layout.file_panel_top_visible;
        let bottom_on = self.layout.file_panel_bottom_visible;
        let mut column = div().flex().flex_col().size_full().min_w(px(0.));
        if top_on {
            let card = self.file_card(window, cx, p);
            column = column.child(
                div()
                    // `.topCard { flex: 1 }` — верх ВСЕГДА остаток
                    .flex_1()
                    .min_h(px(0.))
                    .w_full()
                    .child(gap_wrap(crate::ui::card::card(p, card))),
            );
        }
        if bottom_on {
            let card = self.file_bottom_card(window, cx, p, file_bottom_px, top_on);
            column = column.child(card.when(top_on, |el| {
                el.mt(px(kamin_metrics::gap()))
                    .child(self.splitter(DragKind::FileBottom, cx))
            }));
        }
        column.into_any_element()
    }

    /// Блок файлов: переключатель Files | Web и то, что им выбрано.
    fn file_card(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        p: &'static Palette,
    ) -> AnyElement {
        let web = self.layout.file_panel_mode == "web";
        let panels = !web && !self.ed.panels.tabs.is_empty();
        let files = !self.ed.editor_tabs.is_empty();
        // The tabs that stand in the head: of the panels of extensions, which
        // have the files as their first one, or of the files.
        let tabs = if panels {
            self.editor_panel_tabs(window, cx, p)
        } else if files {
            self.file_tabs(window, p, !web)
        } else {
            let name = if web { "Web" } else { "Files" };
            pane::title(name, p).pl(px(7.0)).into_any_element()
        };
        let content = if web {
            self.file_top_web(window, cx, p)
        } else if files {
            let row = panels.then(|| pane::row().child(self.file_tabs(window, p, true)));
            let body = self.file_top_editor(cx, p);
            let column = div().flex().flex_col().size_full().min_h(px(0.));
            column.children(row).child(body).into_any_element()
        } else {
            self.file_top_tree(p)
        };
        let content = if panels {
            self.editor_groups(content, cx, p)
        } else {
            content
        };
        // Внешний drop файла (из Explorer) → открыть в редакторе.
        div()
            .flex()
            .flex_col()
            .size_full()
            .min_h(px(0.))
            .on_drop(cx.listener(|this, paths: &gpui::ExternalPaths, _, cx| {
                let (paths, tx) = (paths.paths().to_vec(), this.tx.clone());
                std::thread::spawn(move || {
                    for path in paths.iter().filter(|path| path.is_file()) {
                        let path = path.display().to_string();
                        let _ = tx.try_send(ShellEvent::Ed(EdEvent::OpenFile(path)));
                    }
                });
                cx.notify();
            }))
            // Внутренний drag из дерева → открыть файл
            .on_drop(
                cx.listener(|this, f: &crate::ui::file_list::DraggedFile, _, cx| {
                    // Мультивыбор открывается целиком (`dragPaths`)
                    for path in f.paths.iter() {
                        let _ = this
                            .tx
                            .try_send(ShellEvent::Ed(EdEvent::OpenFile(path.clone())));
                    }
                    cx.notify();
                }),
            )
            .child(
                pane::tab_head(p)
                    .child(tabs)
                    .child(self.file_modes(web, p))
                    .child(crate::ui::file_panel_menu::file_panel_dots(
                        self.file_panel_menu.is_some(),
                        &self.tx,
                        p,
                    )),
            )
            .child(
                div()
                    .flex()
                    .flex_col()
                    .flex_1()
                    .min_w(px(0.))
                    .min_h(px(0.))
                    .child(content),
            )
            .into_any_element()
    }

    /// Files | Web.
    fn file_modes(&self, web: bool, p: &Palette) -> gpui::Div {
        const MODES: crate::ui::motion::glide::Strip = pane::switch_strip("file-modes");
        let item = |id: &'static str, text: &'static str, mode: &'static str, on: bool| {
            let tx = self.tx.clone();
            pane::switch_item(MODES, id, text, on, p)
                .focus_ring(id, 7.0, rgba(p.accent_primary))
                .on_press(move |_, _| {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::SetFileMode(mode)));
                })
        };
        pane::switch(MODES, p)
            .child(probe_area("file-mode-tabs"))
            .child(item("fpm-files", "Files", "files", !web))
            .child(item("fpm-web", "Web", "web", web))
            .child(MODES.layer())
    }

    fn file_bottom_card(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
        p: &'static Palette,
        file_bottom_px: f32,
        beside_file: bool,
    ) -> gpui::Div {
        // Слот centralBottom: стрип-панель (как у центральных
        // нижних оригинала), консоль = тул слота
        let slot = crate::activity::PanelSlot::CentralBottom;
        let body = self.tool_body(slot, p, window, cx);
        // `style={{ height: Npx, flexShrink: 0 }}`
        // (`FilePanel.tsx:145`) — низ ведёт, верх остаток
        div()
            .relative()
            .map(|d| {
                if beside_file {
                    d.h(px(file_bottom_px)).flex_shrink_0()
                } else {
                    d.flex_1().min_h(px(0.))
                }
            })
            // Явная ширина, как у верхней карты: без w_full
            // taffy при определённых размерах давал карте
            // auto→0 (репро юзера: «нижний блок пропал»,
            // probe: central-bottom w=0 при живом верхе).
            .w_full()
            .min_w(px(0.))
            .child(gap_wrap(
                crate::ui::card::card(
                    p,
                    div()
                        .id("central-bottom")
                        .relative()
                        .size_full()
                        .child(probe_area("central-bottom"))
                        .children(
                            self.card_drop_hint_top(crate::activity::PanelSlot::CentralBottom, p),
                        )
                        .child(crate::ui::slot_panel::slot_panel(
                            slot,
                            self.activity.state(slot),
                            "Central Bottom",
                            crate::ui::panel_placeholder::SlotIcon::CenterBottom,
                            true,
                            self.tool_drag_over_index(slot),
                            self.tool_dragging_in(slot),
                            body,
                            &self.tx,
                            p,
                        ))
                        .into_any_element(),
                )
                .into_any_element(),
            ))
    }
}
