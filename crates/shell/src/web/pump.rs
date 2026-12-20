//! Перерисовка по приходу кадра страницы.
//!
//! Очередь CEF мы больше НЕ крутим: он на своём потоке
//! (`multi_threaded_message_loop`, см. `process.rs`). Осталось одно — узнать,
//! что кадр пришёл, и заказать перерисовку.

pub(crate) mod rhythm;

/// Запустить задачу перерисовки. Зовётся один раз при старте приложения.
pub fn start_pump(cx: &mut gpui::App) {
    // Ждём сигнал по каналу, а не по таймеру: таймерная задача просыпалась
    // редко, и кадры показывались только когда пользователь трогал мышь.
    let (wake_tx, wake_rx) = smol::channel::unbounded::<()>();
    super::set_wake(wake_tx);
    cx.spawn(async move |cx| {
        let bg = cx.update(|cx| cx.background_executor().clone());
        while wake_rx.recv().await.is_ok() {
            // Съедаем всё накопившееся: заказ перерисовки нужен ОДИН на кадр,
            // а вью восемь и каждый шлёт свои кадры.
            while wake_rx.try_recv().is_ok() {}
            // Кадр окна — только если его заказали (`repaint_requested`).
            // Доставка сообщений страницам будит насос ради pull'ов и кадра
            // не заказывает (`wake_pump`); раньше флаг читался и
            // отбрасывался, и каждая такая побудка перерисовывала всё окно:
            // во время ответов Claude — сотни побудок в секунду.
            let mut repaint = super::take_repaint_request();
            let mut frames = super::page_frame::take_pending();
            // Вытесненные текстуры освобождаем ЗДЕСЬ, между кадрами: внутри
            // отрисовки атлас трогать нельзя.
            cx.update(super::flush_retired);
            // ТОЧЕЧНО, а не `cx.refresh()`. Тот ставит `window.refreshing` и
            // ОТКЛЮЧАЕТ кэш всех вью на кадр (`vendor/gpui/src/view.rs:212`,
            // `window.rs:1386`) — замер показывал «переиграно вью 0» при
            // полностью размеченных компонентах. `notify` помечает грязным
            // только корень, а кэшированные панели переигрываются.
            if repaint || !frames.is_empty() {
                // Общий ритм (`frame_rhythm`): фоновый кадр — на границе слота,
                // заказы, пришедшие за ожидание, уходят этим же кадром.
                let wait = rhythm::delay(super::gpu_mode::software_render());
                if !wait.is_zero() {
                    bg.timer(wait).await;
                    while wake_rx.try_recv().is_ok() {}
                    repaint |= super::take_repaint_request();
                    frames.extend(super::page_frame::take_pending());
                }
            }
            // Page frames of an unchanged tile are shown by presenting the
            // last scene again; the root is drawn only when one of them is
            // not (another size, a popup, a resize catch-up).
            if !frames.is_empty() && !present_frames(&frames, cx) {
                repaint = true;
            }
            if repaint {
                super::diag::refresh();
                if let Some(root) = repaint_target()
                    && root.update(cx, |_, cx| cx.notify()).is_err()
                {
                    return;
                }
            }
            // Вью, чей шаг анимации наступил (`anim_tick::step_for_view`),
            // уведомляем сами и только их: изолированный вью (`ui::ticking`)
            // перерисуется без корня и соседей.
            let views = crate::ui::anim_tick::take_view_subscribers();
            if !views.is_empty() {
                cx.update(|cx| {
                    for id in views {
                        cx.notify(id);
                    }
                });
            }
            // НЕ ЧАЩЕ ПОЛОВИНЫ КАДРА ДИСПЛЕЯ. Windows отдаёт `WM_PAINT` только когда
            // очередь сообщений окна пуста. Заказывая перерисовку на каждый
            // кадр Chromium (до 300 в секунду на восемь вью), мы очередь не
            // опустошали никогда — и до окна доходило 2-3 `WM_PAINT` из 60
            // тактов vsync (замер patch-счётчиками в vendored gpui). Отсюда и
            // «текстура застыла»: кадры есть, а рисовать их некогда.
            // Отложенные pull'ы страниц — один вызов на вью за тик (см.
            // `web::deliver`): eval на каждую пачку заставлял страницу
            // перевёрстываться сотни раз в секунду.
            super::flush_pending_pulls();
            if super::frames::cleanup_pending() {
                super::wake_pump();
            }
            // Без видеокарты половина кадра дисплея — цена, которую машина не
            // тянет: кадр окна растеризует процессор, и заказы копятся быстрее,
            // чем WARP их отрабатывает (`gpu_mode.rs`).
            bg.timer(super::gpu_mode::repaint_interval()).await;
        }
    })
    .detach();

    // Секундная сводка пути кадра: кадры, отрисовки, заказы (`diag.rs`).
    cx.spawn(async move |cx| {
        let bg = cx.update(|cx| cx.background_executor().clone());
        loop {
            bg.timer(std::time::Duration::from_millis(1000)).await;
            cx.update(|cx| {
                super::diag::report(cx.instrumentation());
                super::diag_why::report(cx.instrumentation());
                // Desktop switches need not send WM_ACTIVATE to their old
                // window. Reuse the existing maintenance tick to reconcile it.
                if let Some(handle) = WINDOW.get() {
                    let _ = handle.update(cx, |_, window, _| {
                        super::focus::window_active(window.is_window_active());
                    });
                }
            });
            // Сначала усыпить ушедшее с экрана, потом выгружать: скрытое вью
            // перестаёт рисовать сразу, а renderer теряет только через TTL.
            super::visibility::sleep_hidden();
            super::reap_hidden();
            super::respawn::tick();
            crate::probe::registry::paint_watchdog();
        }
    })
    .detach();
}

/// The main window: page frames are presented in it (`present_frames`).
static WINDOW: std::sync::OnceLock<gpui::AnyWindowHandle> = std::sync::OnceLock::new();

/// Copy the page frames of `frames` and present the window's last scene with
/// their damage. `false`: some frame needs a window draw.
fn present_frames(frames: &[String], cx: &mut gpui::AsyncApp) -> bool {
    let Some(handle) = WINDOW.get().copied() else {
        return false;
    };
    cx.update(|cx| {
        handle.update(cx, |_, window, _| {
            let shown = super::page_frame::accept(frames, window);
            if shown {
                super::diag::presented();
                window.request_present();
            }
            shown
        })
    })
    .unwrap_or(false)
}

/// Кому адресовать заказ перерисовки: корневой вью окна.
static TARGET: std::sync::OnceLock<gpui::WeakEntity<crate::state::model::RootView>> =
    std::sync::OnceLock::new();

/// Связать веб-слой с главным окном (зовётся из `main` сразу после создания
/// окна): корневой вью — адресат заказов перерисовки; свёртывание окна
/// усыпляет браузеры, уход фокуса из окна гасит каретку в странице.
pub fn attach_window(
    root: gpui::Entity<crate::state::model::RootView>,
    window: &mut gpui::Window,
    cx: &mut gpui::App,
) {
    let _ = TARGET.set(root.downgrade());
    let _ = WINDOW.set(window.window_handle());
    super::focus::window_active(window.is_window_active());
    window
        .observe_window_visibility(|visibility, _, _| {
            super::visibility::set_window_shown(visibility.is_visible());
        })
        .detach();
    root.update(cx, |_, cx| {
        cx.observe_window_activation(window, |_, window, _| {
            super::focus::window_active(window.is_window_active());
        })
        .detach();
    });
}

fn repaint_target() -> Option<gpui::WeakEntity<crate::state::model::RootView>> {
    TARGET.get().cloned()
}
