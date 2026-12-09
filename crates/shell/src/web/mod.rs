//! CEF lifecycle (`plan/101-cef.md`); кадры и элементы — в соседних модулях.
//!
//! На Windows дети CEF (renderer, gpu, network) запускаются копией нашего exe.
//! [`exit_if_child_process`] должна стоять первой строкой main: до probe,
//! сайдкара и окна. Иначе дети тоже откроют TCP-порт, kamin-host и окно.

#[cfg(debug_assertions)]
mod acceptance;
mod availability;
mod blank_probe;
mod browser_actions;
mod browser_client;
mod browser_load;
mod browser_size;
mod browsers;
mod lifecycle;
pub use lifecycle::ensure_html_view;
pub(crate) use lifecycle::reap_hidden;
mod runtime;
#[cfg(debug_assertions)]
pub(crate) use acceptance::{acceptance_log, reset_fixture};
pub(crate) use pump::rhythm as frame_rhythm;
pub(crate) use {
    diag_sink::emit_line as startup_log, diag_sink::flush as flush_startup_log,
    diag_sink::trace_frames, gpu_mode::software_render,
};
mod context_menu;
mod copy_frame;
mod cursors;
mod d3d_device;
mod d3d_log;
mod device_cache;
mod device_generation;
mod diag;
mod diag_activity;
mod diag_clock;
pub(crate) mod diag_event_name;
mod diag_log;
mod diag_outbox;
mod diag_sink;
pub(crate) mod diag_views;
pub(crate) mod diag_why;
mod documents;
mod drag;
#[cfg(test)]
mod drag_tests;
mod element;
mod element_paint;
mod element_registry;
mod focus;
mod frame_size;
mod frames;
mod gpu_mode;
mod gpu_texture;
mod handoff;
mod input;
mod key_codes;
#[cfg(feature = "probe")]
pub(crate) use input::{
    click as probe_mouse_click, modifiers as probe_mouse_modifiers, mouse_move as probe_mouse_move,
    wheel as probe_mouse_wheel,
};
mod keyed_access;
mod keyed_mutex;
mod motion_css;
mod occlusion;
mod open_shared;
mod outbox;
mod page_frame;
mod popup;
mod process;
mod profile_gate;
mod profile_probe;
mod pump;
mod relaunch;
mod render_handler;
mod resources;
mod respawn;
mod scheme;
mod shared_texture;
mod subprocess;
mod typed;
mod visibility;

pub(crate) use availability::recovery;
pub use availability::{Unavailable, unavailable};
pub use diag::{ctx_took, draw_took, drawn, rows_built};
pub use element::{ensure_focus_handles, focus_mounted_view, web_view};
pub use process::{exit_if_child_process, init, shutdown};
pub use profile_gate::Outcome;
pub(crate) use profile_gate::Recovery;
pub(crate) use relaunch::spawn_successor;
pub use relaunch::wait_for_predecessor;
pub use visibility::mark_visible;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};

/// Пришёл новый кадр — окну пора перерисоваться.
static DIRTY: AtomicBool = AtomicBool::new(false);

/// Зовётся из хендлера кадров (чужой поток).
///
/// Будим pump сразу: кадр должен показываться без pointer activity.
pub(crate) fn repaint_requested() {
    diag_why::tick("wake/repaint");
    DIRTY.store(true, Ordering::Relaxed);
    // Будим цикл gpui: без этого окно не перерисовывается, пока не придёт
    // ввод — кадр есть, а на экране старый, «зависает, пока не кликну»
    // (поймано на живом прогоне). Канал будит ждущую задачу, а её пробуждение
    // само поднимает цикл сообщений окна.
    wake_pump();
}

/// Разбудить насос, НЕ заказывая перерисовку.
///
/// Тик насоса делает две разные работы: показывает пришедший кадр и рассылает
/// отложенные `__kaminPull()`. Второе нужно и тогда, когда рисовать нечего:
/// статичная страница кадров не шлёт, а сообщения расширения ей приходят.
/// Поэтому доставка будит насос этим вызовом, а не `repaint_requested()` —
/// иначе каждая пачка сообщений заказывала бы лишний кадр окна (BR-31).
pub(crate) fn wake_pump() {
    if let Some(tx) = WAKE.get() {
        let _ = tx.try_send(());
    }
}

/// Пометить вью непрочитанным и разбудить насос.
///
/// Единая точка: любой путь, ставящий вью в `PULL_PENDING`, обязан будить
/// насос тем же каналом. Иначе `flush_pending_pulls()` выполнится лишь на
/// следующем тике от чужого кадра — а его может не быть вовсе, и страница
/// не заберёт ни события, ни ответы на invoke, пока пользователь не
/// шевельнёт мышью (INC-2026-0002).
pub(crate) fn mark_pull_pending(id: &str) {
    diag_why::tick("wake/pull-pending");
    diag_outbox::marked(id);
    if let Ok(mut set) = PULL_PENDING.lock() {
        set.insert(id.to_string());
    }
    wake_pump();
}

/// Сигнал «пришёл кадр» для задачи перерисовки.
static WAKE: std::sync::OnceLock<smol::channel::Sender<()>> = std::sync::OnceLock::new();

/// Отдать каналу пробуждения отправителя (зовётся один раз при старте).
pub use pump::{attach_window, start_pump};

/// Стендовая клавиша в вью (probe `webkey`): нажатие и отпускание разом.
pub(crate) fn probe_key(id: &str, key: &str, ch: Option<&str>, ctrl: bool, shift: bool, alt: bool) {
    let keystroke = gpui::Keystroke {
        modifiers: gpui::Modifiers {
            control: ctrl,
            alt,
            shift,
            platform: false,
            function: false,
        },
        key: key.to_string(),
        key_char: ch.map(|s| s.to_string()),
    };
    input::key(id, &keystroke, false);
    input::key(id, &keystroke, true);
}

/// Прямая доставка VK в CEF для debug-приёмки раскладок без OS-фокуса.
/// Не меняет раскладку и не использует глобальный SendInput.
#[cfg(feature = "probe")]
pub(crate) fn probe_key_code(
    id: &str,
    code: i32,
    ch: Option<&str>,
    ctrl: bool,
    shift: bool,
    alt: bool,
) {
    use cef::{ImplBrowserHost, KeyEvent, KeyEventType};
    let flags = input::modifiers(
        &gpui::Modifiers {
            control: ctrl,
            shift,
            alt,
            ..Default::default()
        },
        None,
    );
    let character = ch.and_then(|s| s.encode_utf16().next()).unwrap_or(0);
    input::on_browser(id, move |host| {
        for type_ in [KeyEventType::RAWKEYDOWN, KeyEventType::KEYUP] {
            let event = KeyEvent {
                size: std::mem::size_of::<cef::sys::_cef_key_event_t>(),
                type_,
                modifiers: flags,
                windows_key_code: code,
                native_key_code: 0,
                is_system_key: 0,
                character,
                unmodified_character: character,
                focus_on_editable_field: 0,
            };
            host.send_key_event(Some(&event));
        }
    });
}

/// Стендовый фокус клавиатуры в вью (probe `webfocus`).
pub(crate) fn probe_focus(id: &str) {
    focus::focus_view(id);
}

/// SOFTWARE-режим CEF (RDP/WARP/нет GPU): браузеры создаются БЕЗ общих
/// текстур — с `shared_texture_enabled=1` без GPU-композитинга CEF не шлёт
/// кадры ВООБЩЕ (ни accelerated, ни on_paint; поймано стендом). Включается:
/// детектом RDP-сессии на старте или форсом `KAMIN_CEF_FORCE_SW`.
/// Ватчдог меняет профиль только отказавшего экземпляра, не соседних вью.
static SW_MODE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn sw_mode() -> bool {
    SW_MODE.load(std::sync::atomic::Ordering::Relaxed)
}

pub(crate) fn set_sw_mode(on: bool) {
    if on && !SW_MODE.swap(on, std::sync::atomic::Ordering::Relaxed) {
        diag_sink::emit_line("[boot] cef_software=true (RDP/нет GPU-композитинга)".into());
    }
}

/// Открыто ли сейчас контекст-меню страницы (флаг для Esc в обёртке вью).
static MENU_OPEN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn set_menu_open(open: bool) {
    MENU_OPEN.store(open, std::sync::atomic::Ordering::Relaxed);
}

pub(crate) fn menu_open() -> bool {
    MENU_OPEN.load(std::sync::atomic::Ordering::Relaxed)
}

/// Исполнить команду контекст-меню страницы (клик по пункту в слое).
pub(crate) fn execute_menu_command(id: &str, cmd: i32) {
    context_menu::execute(id, cmd);
}

pub(crate) use focus::blur_if_outside;
#[cfg(test)]
pub(crate) use occlusion::covered as covered_by_overlay;
pub(crate) use occlusion::{begin_frame as begin_overlay_frame, cover as cover_overlay};

pub fn set_wake(tx: smol::channel::Sender<()>) {
    let _ = WAKE.set(tx);
}

// Перерисовку заказывает pump через notify; InvalidateRect вызывает WM_PAINT loop.

/// Забрать и сбросить признак «есть новый кадр» (поток UI).
pub fn take_repaint_request() -> bool {
    DIRTY.swap(false, Ordering::Relaxed)
}

/// Адрес для обкатки Ф2: страница видна целиком и хорошо заметна на глаз.
pub const DEMO_URL: &str = "https://example.com";

/// Выбросить текстуры кадров, вытесненных новыми. Зовётся с потока UI между
/// кадрами — внутри отрисовки атлас трогать нельзя.
pub fn flush_retired(cx: &mut gpui::App) {
    for old in frames::take_retired() {
        cx.drop_image(old, None);
    }
}

/// Живы ли браузеры CEF. Флага больше нет: CEF — единственный путь.
pub fn enabled() -> bool {
    process::is_live()
}

#[cfg(test)]
mod document_revision_tests;

/// Отдать странице пачку сообщений расширения.
///
/// В скрипт кладём только НОМЕР пачки: тело страница забирает запросом
/// (`web/outbox.rs` объясняет, почему не одним куском).
pub(crate) fn forget_messages(view_id: &str) {
    outbox::forget(view_id);
    PULL_PENDING.lock().unwrap().remove(view_id);
}

pub fn deliver(view_id: &str, owner: &str, document: &str, json: String) {
    diag_why::post(view_id);
    let id = view_id;
    if !documents::enqueue(id, owner, document, json) {
        return;
    }
    // Страница заберёт ВСЁ накопленное для себя: пачки идут быстрее, чем она
    // успевает приходить, и нумеровать их незачем.
    //
    // КОАЛЕСИНГ: раньше `execute_script` шёл на КАЖДУЮ пачку — на реплей-
    // шторме это сотни eval'ов в секунду, каждый провоцирует у страницы
    // перевёрстку и новый кадр (на RDP это прямой источник фризов). Ставим
    // флаг «есть непрочитанное» и дёргаем pull ОДИН раз за тик насоса.
    mark_pull_pending(id);
}

/// Вью с непрочитанным outbox — pull для них шлётся раз за тик (`pump`).
static PULL_PENDING: std::sync::LazyLock<std::sync::Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(|| std::sync::Mutex::new(std::collections::HashSet::new()));

/// Разослать отложенные `__kaminPull()` — один вызов на вью за тик.
pub(crate) fn flush_pending_pulls() {
    let ids: Vec<String> = match PULL_PENDING.lock() {
        Ok(mut set) => set.drain().collect(),
        Err(_) => return,
    };
    for id in ids {
        if browsers::exists(&id) {
            diag_why::tick("pull/dispatched");
            diag_outbox::dispatched(&id);
            browsers::execute_script(&id, "window.__kaminPull()");
        }
    }
}

/// Шаг назад по истории вью.
pub fn go_back(view_id: &str) {
    with_view(view_id, browsers::go_back);
}

/// Шаг вперёд по истории вью.
pub fn go_forward(view_id: &str) {
    with_view(view_id, browsers::go_forward);
}

/// Перечитать страницу вью.
pub fn reload(view_id: &str) {
    with_view(view_id, browsers::reload);
}

/// Открыть инструменты разработчика для вью.
pub fn open_devtools(view_id: &str) {
    with_view(view_id, browsers::open_devtools);
}

/// Выполнить действие над вью, если он уже поднят.
fn with_view(view_id: &str, action: fn(&str)) {
    let id = view_id;
    if browsers::exists(id) {
        action(id);
    }
}

/// Открыть в существующем вью другой адрес. Пусто, если вью ещё нет.
pub fn navigate(view_id: &str, url: &str) {
    let id = view_id;
    if browsers::exists(id) {
        browsers::navigate(id, url);
    }
}

/// Выполнить JS в странице вью. Пусто, если вью нет — так расширение может
/// слать сообщения, не зная, поднят ли уже браузер.
pub fn execute_script(view_id: &str, js: &str) {
    let id = view_id;
    if browsers::exists(id) {
        browsers::execute_script(id, js);
    }
}

/// Все живые вью (для рассылок вроде смены темы `webview_theme::push_live`).
pub fn all_view_ids() -> Vec<String> {
    browsers::ids()
}

pub fn open(id: &str, url: &str, width: i32, height: i32, scale: f32) {
    browsers::open(id, url, width, height, scale);
}

#[cfg(test)]
#[path = "pump_wake_tests.rs"]
mod pump_wake_tests;

/// Готовность подтверждается текущим документом и первым кадром, а не HTML.
pub(crate) fn ready(id: &str) -> bool {
    browsers::ready(id)
}
pub(crate) fn failed(id: &str) -> bool {
    browsers::exhausted(id)
}
pub(crate) fn document_ready(id: &str, incarnation: u64, document: u64) -> bool {
    let accepted = browsers::document_ready(id, incarnation, document);
    if accepted {
        repaint_requested();
    }
    accepted
}
pub(crate) fn dispose(id: &str) {
    browsers::dispose(id);
}

pub(crate) use browsers::dispose_owner;
#[cfg(test)]
pub(crate) use visibility::notify_view_state;

/// Завершение обратного RPC относится только к тому же владельцу и документу.
pub(crate) use browser_actions::reverse_complete;
