//! Кадр главного окна: `Render for RootView`.
//!
//! Сама сборка разложена по соседям — `state::frame` (пролог кадра),
//! `state::metrics` (размеры), `state::columns` (колонки и тело),
//! `state::handlers` (действия и мышь). Здесь остался только порядок

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use crate::ui::typo::ui_font;
use gpui::prelude::*;
use gpui::{AnyElement, Context, IntoElement, Render, Window, div};

impl Render for RootView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        crate::ui::motion::layout::advance(window, cx);
        crate::web::drawn();
        #[cfg(all(debug_assertions, windows))]
        crate::native_acceptance::device::observe(window);
        let _held = crate::web::diag_held::event("window/build");
        let _draw_started = std::time::Instant::now();
        let _ctx_started = std::time::Instant::now();
        let crate::state::frame_ctx::FrameCtx {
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
        } = self.frame_ctx(window, cx);
        crate::web::ctx_took(_ctx_started.elapsed().as_micros() as u32);
        // Прыжок размера (разворот/восстановление): каскады раскладки опираются
        // на probe-замеры ПРОШЛОГО кадра — заказываем следующий кадр, пока
        // размер не устаканится. Сходится за 1-2 кадра, в покое не срабатывает.
        if self.last_frame_viewport != (viewport_w, viewport_h) {
            self.last_frame_viewport = (viewport_w, viewport_h);
            cx.notify();
        }
        let zen = self.zen_shown();
        let body = if zen {
            self.zen_body(p, window, cx)
        } else {
            // Welcome (~30 элементов) нужен только ветке «нет активной сессии»:
            // при живой сессии строить его и выбрасывать — работа в мусор.
            let welcome_el: AnyElement = if has_active {
                gpui::Empty.into_any_element()
            } else {
                self.welcome(p)
            };
            let chat_content: AnyElement = self.chat_content(window, cx, p, has_active, welcome_el);

            // ── Колонка чата: chat + mainBottom drawer (по mainBottomVisible)
            let main_column: AnyElement =
                self.main_column(window, cx, p, no_sessions, main_split, chat_content);

            // ── Файловая колонка: [modeHeader Files|Web] + контент + drawer
            let file_column: AnyElement = self.file_column(window, cx, p, file_bottom_px);

            // ── Правая колонка: [card+rail] / handle(pr 48) / [card+rail]
            let right_column_el: AnyElement = self.right_column(window, cx, p);

            // Панельные элементы (сиблинги в body-flex) — вынесены, т.к. body
            // условно показывает либо колонки, либо welcome на всю область.
            let crate::state::columns::wraps::Wraps {
                main_wrap,
                file_wrap,
                right_wrap,
            } = self.column_wraps(
                cx,
                main_column,
                file_column,
                right_column_el,
                file_w,
                right_w,
            );
            self.body_row(
                p,
                main_wrap,
                file_wrap,
                right_wrap,
                log_filter_focused,
                design_input_focused,
                no_sessions,
            )
        };
        // The chats have the whole width under the strip.
        let left = (!zen).then(|| self.left_side(window, cx, p, sidebar_w));
        let sidebar_handle = (!zen).then(|| self.sidebar_handle(cx)).flatten();
        let top = self.top_strip(p, window, viewport_w);
        let status = crate::ui::status_bar::status_bar(
            self.status_counts,
            self.update_available.as_ref().map(|u| u.version.clone()),
            self.update_progress,
            self.status_items.values().cloned().collect(),
            !self.ed.editor_tabs.is_empty(),
            self.ed.editor_tabs.get(self.ed.editor_active).map(|tab| {
                let caret = tab.input.read(cx).cursor_position();
                (caret.line + 1, caret.character + 1)
            }),
            self.ed
                .editor_tabs
                .get(self.ed.editor_active)
                .map(|t| t.eol)
                .filter(|_| !self.ed.editor_tabs.is_empty()),
            env!("CARGO_PKG_VERSION"),
            &self.tx,
            p,
        );
        let root = div()
            .relative()
            .track_focus(&self.focus_handle)
            .key_context(self.keys_go_to())
            // `window.addEventListener("scroll", …, true)` оригинала
            // (`FileContextMenu.tsx:50,53`): ЛЮБОЕ прокручивание закрывает
            // файловое контекст-меню. `on_scroll_wheel` тут не годится — он
            // работает в bubble-фазе и только когда никакой вложенный
            // скроллер колесо не забрал; регистрируем оконный слушатель
            // капчур-фазы через канвас
            // Ховер-пилюля группы иногда залипала: если `mouseleave` не
            // пришёл (строка перерисовалась, курсор ушёл рывком), она висела
            // вечно. Любое НАЖАТИЕ в окне её снимает — как в оригинале, где
            // поповер живёт только на `:hover` (баг найден юзером)
            .when(self.hover_pill.is_some(), |root| {
                let tx = self.tx.clone();
                root.child(before_all(move |_: &gpui::MouseDownEvent| {
                    let _ = tx.try_send(ShellEvent::DismissHoverPill);
                }))
            })
            // Меню веб-страницы: ЛЮБОЕ нажатие закрывает (клик по пункту
            // успевает отправить свою команду в bubble-фазе того же клика).
            .when(self.web_menu.is_some(), |root| {
                let tx = self.tx.clone();
                root.child(before_all(move |_: &gpui::MouseDownEvent| {
                    let _ = tx.try_send(ShellEvent::WebMenu(None));
                }))
            })
            .when(self.file_menu.is_some(), |root| {
                let tx = self.tx.clone();
                root.child(before_all(move |_: &gpui::ScrollWheelEvent| {
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::CloseFileMenu));
                }))
            })
            // Клик мимо веб-вью гасит фокус страницы: без этого каретка в
            // чате/консоли мигала и ловила ввод после ухода в наш интерфейс.
            .child(before_all(|e: &gpui::MouseDownEvent| {
                crate::web::blur_if_outside(e.position.x.into(), e.position.y.into());
            }))
            // ↑/↓ в инпут-оверлеях перехватываем в ФАЗЕ CAPTURE: фокус
            // держит `Input` оверлея, и его собственная обработка стрелок
            // (движение каретки) съедает клавишу раньше корневых биндингов.
            .capture_key_down(cx.listener(|this, ev: &gpui::KeyDownEvent, _, cx| {
                if this.picker_key(&ev.keystroke, cx) {
                    cx.stop_propagation();
                    cx.notify();
                }
            }))
            .map(|root| self.bind_actions(root, cx))
            .map(|root| self.bind_mouse(root, cx))
            .flex()
            .size_full()
            .font(ui_font())
            .text_color(rgba(p.text_primary))
            .line_height(gpui::relative(1.25))
            .map(|root| self.with_canvas_layers(root, p, cx))
            .children(left)
            .child(
                div()
                    .relative()
                    .flex_1()
                    .min_w(gpui::px(0.))
                    .h_full()
                    .flex()
                    .flex_col()
                    .when(!zen, |sheet| sheet.children(crate::ui::card::sheet(p)))
                    .child(
                        gpui::div()
                            .relative()
                            .flex_shrink_0()
                            .when(zen, |sheet| sheet.children(crate::ui::card::sheet(p)))
                            .child(top),
                    )
                    .child(body)
                    .when(!zen, |column| column.child(status))
                    .children(sidebar_handle),
            )
            // Скрим под инпутными оверлеями затемняет фон только в main.
            .map(|root| self.with_main_overlays(root))
            // Весь стек оверлеев (тултипы/меню/пикеры/модалки) — слоем
            // ЭТОГО окна, второго окна больше нет.
            .child(self.overlay_stack(window, cx));
        crate::web::draw_took(_draw_started.elapsed().as_micros() as u32);
        root
    }
}

/// Hears an event of the whole window before any element does. GPUI takes
/// such a listener only while it paints, and paints nothing without a size.
fn before_all<E: gpui::MouseEvent>(heard: impl Fn(&E) + 'static) -> impl IntoElement {
    gpui::canvas(
        |_, _, _| {},
        move |_, (), window, _| {
            window.on_mouse_event(move |event: &E, phase, _, _| {
                if phase == gpui::DispatchPhase::Capture {
                    heard(event);
                }
            });
        },
    )
    .absolute()
    .inset_0()
}
