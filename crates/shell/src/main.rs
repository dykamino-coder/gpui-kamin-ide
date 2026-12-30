#![allow(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "process entry point owns console diagnostics"
)]
// GUI-subsystem в release: console-subsystem дарил packaged-приложению чёрное
// консольное окно. В dev (debug_assertions) консоль остаётся — туда идут логи
// сайдкара при запуске из терминала.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! KaminIDE GPUI shell — точка входа.
//!
//! Карта на один экран (подробности — в `ARCHITECTURE.md` в корне репозитория):
//!
//! * `host` — связь с процессом `kamin-host`: входящие события и запросы;
//! * `state` — состояние окна (`RootView`), обработчики событий и сборка кадра;
//! * `ui` — компоненты интерфейса, чистые функции без знания о состоянии;
//! * `web` — страницы на CEF: чат Bridge, браузер, вью расширений;
//! * `term` — терминал, `icon_theme` — иконки файлов, `probe` — отладочный канал.
//!
//! Событие идёт по кругу: клик в `ui` → канал → `state/events/dispatch.rs` →
//! обработчик правит `RootView` → следующий кадр собирается заново.
//!
mod actions;
mod activity;
mod assets;
mod atomic_file;
mod backdrop;
mod bounded_cache;
mod colors;
#[cfg(windows)]
mod contrib_keys;
mod dead_key;
mod disk;
mod disk_entry;
mod disk_error;
mod drag_flag;
mod editor_file;
mod editor_lsp;
mod environment;
mod events;
mod file_names;
mod file_undo;
mod file_writer;
mod fs_watch;
mod host;
mod host_link;
mod icon_light;
mod icon_raster;
mod icon_theme;
mod indentation;
mod interface_size;
mod job;
mod layout_store;
mod layout_visibility;
mod legacy_bridge;
mod list_cursor;
#[cfg(any(debug_assertions, test))]
mod native_acceptance;
mod os_clipboard;
mod os_open;
mod output_log;
mod overlay;
mod probe;
mod root;
mod shutdown;
mod slot_toggle;
mod startup;
mod state;
mod term;
#[cfg(test)]
mod test_temp;
mod text_filter;
mod theme;
mod theme_sync;
mod toast;
mod ui;
mod update_check;
mod update_download;
mod update_leftovers;
mod updater;
mod web;
mod when;
mod win_integration;
mod window_place;

use gpui::{AppContext as _, TitlebarOptions, WindowOptions, px, size};
use gpui_component::Root;
use kamin_metrics as m;

use root::RootView;

#[global_allocator]
static ALLOC: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    // Политика арен mimalloc действует только для арен, зарезервированных
    // после неё, поэтому — до любой аллокации, в том числе у детей CEF.
    kamin_alloc::configure();
    // Дочерние процессы CEF — это копии нашего exe. Они обязаны уйти отсюда
    // до probe, сайдкара и окна (`web/process.rs`).
    web::exit_if_child_process();
    #[cfg(debug_assertions)]
    if std::env::args().any(|arg| arg == "--native-acceptance-capabilities") {
        println!("debug-native-acceptance-v1");
        return;
    }
    // Общий Job: дети CEF в группе приложения и умирают вместе с ним.
    job::adopt_children();

    // Crash handler сохраняет модуль/адрес в cache/crash.log даже без консоли.
    kamin_crash::install("main", kamin_crash::AfterReport::SystemDialog);

    // DirectComposition сохраняет прозрачность при ресайзе. WM_SIZE +
    // resize_boost чинят разворот; GPUI_DISABLE_DIRECT_COMPOSITION=true → blit.
    // SAFETY: до Application::new, второго потока ещё нет.
    if crate::environment::var_os("GPUI_DISABLE_DIRECT_COMPOSITION").is_none() {
        unsafe { std::env::set_var("GPUI_DISABLE_DIRECT_COMPOSITION", "false") };
    }

    if startup::forward_launch() {
        return;
    }

    #[cfg(feature = "probe")]
    probe::host::start();
    #[cfg(not(feature = "probe"))]
    shutdown::listening();

    // Подтяжка данных прод-KaminIDE (host-сессии + bridge-конфиг/чаты) — ДО
    // старта host: он читает сторы один раз при подъёме.
    host::migrate_prod::run();

    // Сайдкар kamin-host + WS: события в GPUI через smol-канал.
    // Процесс поднимается, пока главный поток занят CEF.
    let _ = host_link::t0();
    let (tx, rx) = smol::channel::unbounded::<host_link::ShellEvent>();
    host_link::start(tx.clone());

    startup::begin_ahead();
    // CEF поднимаем в браузерном процессе; кадры и элементы — следующие фазы.
    // ⚠ Отложить init за первый кадр НЕЛЬЗЯ: пробовано (#76, холодный старт) —
    // окно рисуется ЧЁРНЫМ (init участвует в постановке D3D/подложки до окна);
    // откатано сразу по скрину.
    web::init();

    #[cfg(debug_assertions)]
    native_acceptance::startup();
    startup::run(move |cx| {
        startup::configure(cx);
        web::diag_held::start();

        // Насос CEF: очередь событий и перерисовка по приходу кадра.
        web::start_pump(cx);

        cx.spawn(async move |cx| {
            let (window_bounds, display_id) = cx.update(|cx| window_place::restore(cx));
            let options = WindowOptions {
                window_bounds: Some(window_bounds),
                display_id,
                focus: startup::focus(),
                // Нативный хедер убит: frameless, титлбар рисуем сами
                // (ui/titlebar). Заголовок всё равно задаём — им подписаны
                // строки диспетчера задач и Alt+Tab.
                titlebar: Some(TitlebarOptions {
                    title: Some("KaminADE".into()),
                    appears_transparent: true,
                    traffic_light_position: Some(gpui::point(px(9.0), px(9.0))),
                }),
                window_min_size: Some(size(px(m::WINDOW_MIN_WIDTH), px(m::WINDOW_MIN_HEIGHT))),
                ..Default::default()
            };
            let mut view_slot = None;
            let view_tx = tx.clone();
            cx.open_window(options, |window, cx| {
                #[cfg(feature = "probe")]
                probe::keyboard::start(window.window_handle(), cx);
                #[cfg(feature = "probe")]
                probe::file_drop::start(window.window_handle(), cx);
                // Отдельного overlay-окна нет — весь стек оверлеев рисует слой
                // главного окна (`state/overlay_stack.rs`). Его HWND ждут
                // подложка web и тосты.
                overlay::set_main_hwnd(toast::raw_hwnd(window));
                let view = cx.new(|cx| RootView::new(view_tx, cx));
                RootView::guard_window_close(&view, window, cx);
                view.update(cx, |_, cx| {
                    cx.observe_window_visibility(window, |_, _, _, cx| cx.notify())
                        .detach();
                    cx.observe_window_bounds(window, |_, window, cx| {
                        if window.is_visible() {
                            window_place::remember(window, cx);
                        }
                    })
                    .detach();
                });
                let fh = view.read(cx).focus_handle.clone();
                state::frame::focus::own_keys(&fh, window, cx);
                view_slot = Some(view.clone());
                // Заказы перерисовки на приход кадров CEF адресуем ЭТОМУ вью:
                // `cx.refresh()` глушил бы кэш панелей (`web/pump.rs`).
                web::attach_window(view.clone(), window, cx);
                // Фон окна рисует корневой канвас `RootView`: фон `Root`
                // перекрывал бы его собственный слой (0.7.1: `Root` — `Styled`,
                // свой стиль ложится поверх фона темы).
                cx.new(|cx| {
                    gpui::Styled::bg(Root::new(view, window, cx), gpui::transparent_black())
                })
            })?;

            // Насос событий host_link → RootView (foreground)
            if let Some(view) = view_slot {
                while let Ok(event) = rx.recv().await {
                    view.update(cx, |v, cx| {
                        // Имя — до `apply`, который забирает событие: в `[why]`
                        // видно, какое событие хоста заказало кадр окна.
                        let event_name = crate::web::diag_event_name::name(&event);
                        let _held = crate::web::diag_held::event(event_name);
                        let output = matches!(
                            &event,
                            crate::host_link::ShellEvent::Term(
                                crate::events::TermEvent::TermWakeup { .. }
                            )
                        );
                        let needs_frame = v.apply(event, cx);
                        if needs_frame {
                            crate::web::diag_why::tick(event_name);
                        }
                        // Пропсы компонентов обновляем ЗДЕСЬ, а не в
                        // рендере: `notify` из фазы отрисовки не помечает
                        // окно грязным и нового кадра не заказывает
                        // (`vendor/gpui/src/window.rs:117-127`), то есть
                        // проверка изменений молча не работала.
                        if !output {
                            v.sync_panels(cx);
                        }
                        // Холостые события (вывод терминала, доставка
                        // страницам) кадра не заказывают; остальные — через
                        // насос, в общем ритме кадров (`frame_rhythm`).
                        if needs_frame {
                            crate::web::repaint_requested();
                        }
                    });
                }
            }
            Ok::<_, anyhow::Error>(())
        })
        .detach();
    });

    shutdown::run();
}
