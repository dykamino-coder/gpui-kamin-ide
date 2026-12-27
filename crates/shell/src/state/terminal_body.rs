//! Тело тула «Терминал»: тулбар профилей, грид xterm-подобного вывода,
//! ресайз по фактическим размерам области и колесо прокрутки.

use gpui::prelude::*;
use gpui::{AnyElement, Context, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::rgba;
use crate::root::{RootView, TERM_CELL_H, TERM_CELL_W};

impl RootView {
    /// Тело активного терминала слота (см. модульный комментарий).
    /// `None` — тула нет: ранний выход внутри тела так и остался ранним.
    pub(crate) fn terminal_tool_body(
        &mut self,
        p: &'static Palette,
        cx: &mut Context<Self>,
    ) -> Option<AnyElement> {
        // Ресайз по фактическим размерам грид-области (bounds прошлого
        // кадра из probe_registry; шрифт моно 13px → ячейка 7.8×17)
        if let (Some(term), Some([_, _, w, h])) = (
            self.term.terminals.get_mut(self.term.term_active),
            crate::probe::registry::bounds_of("terminal"),
        ) {
            let cols = (w / TERM_CELL_W).floor() as u16;
            let rows = (h / TERM_CELL_H).floor() as u16;
            if term.exit.is_none() {
                term.resize(cols, rows);
            }
        }
        let height = crate::probe::registry::bounds_of("terminal").map_or(0.0, |[.., h]| h);
        // Локальный PTY-терминал (создаётся лениво при первом показе)
        let Some(t) = self.term.terminals.get(self.term.term_active) else {
            // Карта и тулбар рисуются ВСЕГДА (`TerminalView.tsx:55-72`);
            // `.empty` — codicon-terminal 28 op .6 + подпись fs-sm —
            // лежит внутри `.body`, а не вместо всей панели
            let toolbar = crate::ui::term_toolbar::term_toolbar(
                &self.term.terminals,
                self.term.term_active,
                self.term.term_menu_open,
                self.term.term_default_shell.as_deref(),
                &self.term.term_tab_scroll,
                std::mem::take(&mut self.term.reveal_active),
                crate::probe::registry::bounds_of("terminal")
                    .map(|[_, _, w, _]| w)
                    .unwrap_or(280.0),
                self.main_viewport.0,
                self.main_viewport.1,
                p,
                &self.tx,
            );
            return Some(
                div()
                    .size_full()
                    .min_h(px(0.))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .size_full()
                            .min_h(px(0.))
                            .overflow_hidden()
                            .bg(rgba(p.bg_mantle))
                            .rounded(px(m::RADIUS_PANEL_BODY))
                            .child(toolbar)
                            .child(
                                div()
                                    .flex_1()
                                    .min_h(px(0.))
                                    .flex()
                                    .flex_col()
                                    .items_center()
                                    .justify_center()
                                    .gap(px(m::SPACE_2))
                                    .bg(rgba(p.editor_bg))
                                    .rounded(px(m::RADIUS_PANEL_BODY))
                                    .text_color(rgba(p.text_muted))
                                    .child(crate::ui::icon::codicon("\u{ea85}", 28.0).opacity(0.6))
                                    .child(div().text_size(px(m::FS_SM)).child(
                                        "No terminal yet — pick a shell from the “+” menu.",
                                    )),
                            ),
                    )
                    .into_any_element(),
            );
        };
        let screen = t.screen(
            &crate::state::term_grid::ink(p),
            self.term.find.as_mut().map(|f| &mut f.find),
        );
        let grid_el = crate::state::term_grid::term_grid(self, t, screen.clone(), p, cx);
        let find = self
            .term
            .find
            .as_ref()
            .map(|f| crate::ui::term_find::term_find(&f.find, &f.input, p, cx));
        let panel_w = crate::probe::registry::bounds_of("terminal")
            .map(|[_, _, w, _]| w)
            .unwrap_or(280.0);
        let toolbar = crate::ui::term_toolbar::term_toolbar(
            &self.term.terminals,
            self.term.term_active,
            self.term.term_menu_open,
            self.term.term_default_shell.as_deref(),
            &self.term.term_tab_scroll,
            std::mem::take(&mut self.term.reveal_active),
            panel_w,
            self.main_viewport.0,
            self.main_viewport.1,
            p,
            &self.tx,
        );
        Some(
            div()
                .relative()
                .size_full()
                .min_h(px(0.))
                .child(
                    div()
                        .id("terminal-body")
                        .track_focus(&self.terminal_focus)
                        .key_context("Terminal")
                        .on_key_down(cx.listener(Self::term_key_down))
                        // Внутренний drag из дерева → путь в PTY
                        .on_drop(cx.listener(
                            |this, f: &crate::ui::file_list::DraggedFile, _, cx| {
                                if let Some(term) =
                                    this.term.terminals.get_mut(this.term.term_active)
                                {
                                    // Мультивыбор: все пути через пробел
                                    // (`dragPaths`)
                                    let line = f
                                        .paths
                                        .iter()
                                        .map(|p| {
                                            let s = p.replace('/', "\\");
                                            if s.contains(' ') {
                                                format!("\"{s}\"")
                                            } else {
                                                s
                                            }
                                        })
                                        .collect::<Vec<_>>()
                                        .join(" ");
                                    term.paste(&line);
                                    cx.notify();
                                }
                            },
                        ))
                        // Drop файла → путь в PTY (пробел в пути → кавычки)
                        .on_drop(cx.listener(|this, paths: &gpui::ExternalPaths, _, cx| {
                            if let Some(term) = this.term.terminals.get_mut(this.term.term_active) {
                                let joined = paths
                                    .paths()
                                    .iter()
                                    .map(|p| {
                                        let s = p.display().to_string();
                                        if s.contains(' ') {
                                            format!("\"{s}\"")
                                        } else {
                                            s
                                        }
                                    })
                                    .collect::<Vec<_>>()
                                    .join(" ");
                                term.paste(&joined);
                                cx.notify();
                            }
                        }))
                        .on_mouse_down(gpui::MouseButton::Left, {
                            let fh = self.terminal_focus.clone();
                            move |_, window, cx| window.focus(&fh, cx)
                        })
                        .flex()
                        .flex_col()
                        .size_full()
                        .min_h(px(0.))
                        .overflow_hidden()
                        // .root оригинала: mantle-карта, margin 0 6 6, radius-md —
                        // отступы даёт обёртка ниже (padding), иначе карта выезжает
                        // за правый край панели
                        .bg(rgba(p.bg_mantle))
                        .rounded(px(m::RADIUS_PANEL_BODY))
                        .font_family(crate::ui::term_canvas::FONT)
                        .text_size(px(crate::ui::term_canvas::FONT_SIZE))
                        .line_height(px(TERM_CELL_H))
                        .text_color(rgba(p.editor_fg))
                        .child(toolbar)
                        .child(
                            // .body: editor-bg поверхность (общая с активным
                            // табом тулбара); .session инсеты 8/22/10/14
                            div()
                                .flex_1()
                                .min_h(px(0.))
                                .relative()
                                .bg(rgba(p.editor_bg))
                                .rounded(px(m::RADIUS_PANEL_BODY))
                                .overflow_hidden()
                                .pt(px(8.0))
                                .pr(px(22.0))
                                .pb(px(10.0))
                                .pl(px(14.0))
                                .flex()
                                .flex_col()
                                .child(
                                    viewport::slot(
                                        grid_el,
                                        t.exit.map(|_| t.term.clone()),
                                        viewport::updated(t.id, cx.weak_entity()),
                                    )
                                    .child(
                                        crate::ui::term_scrollbar::term_scrollbar(
                                            t, height, &screen,
                                        ),
                                    ),
                                )
                                .when_some(t.error.clone(), |el, message| {
                                    el.child(div().text_color(rgba(p.accent_red)).child(message))
                                })
                                .when_some(t.exit, |el, code| {
                                    el.child(crate::ui::term_exit::term_exit(
                                        t.id, code, p, &self.tx,
                                    ))
                                }),
                        ),
                )
                // Не внутри тела: его клавиши уходят программе.
                .children(find)
                .into_any_element(),
        )
    }
}

#[path = "terminal_viewport.rs"]
mod viewport;
