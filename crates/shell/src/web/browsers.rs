//! Реестр экземпляров CEF. Вызовы CEF всегда вне блокировки автомата.
pub(crate) use super::browser_size::{
    nudge, resize, resize_pending, scale_of, take_dance, wanted_size,
};
use super::runtime::{Phase, Runtime};
use cef::*;
use std::sync::{LazyLock, Mutex};
use std::time::Instant;
static RUNTIME: LazyLock<Mutex<Runtime<Browser>>> =
    LazyLock::new(|| Mutex::new(Runtime::default()));
pub(super) fn token(id: &str) -> Option<u64> {
    let r = RUNTIME.lock().ok()?;
    let e = r.entries.get(id)?;
    r.current(id, e.incarnation).then_some(e.incarnation)
}
pub(super) fn publish<T>(id: &str, token: u64, f: impl FnOnce() -> T) -> Option<T> {
    let r = RUNTIME.lock().ok()?;
    r.current(id, token).then(f)
}
/// Capture and use a document address without crossing a renderer replacement.
pub(super) fn with_owner<T>(id: &str, owner: &str, f: impl FnOnce(u64) -> T) -> Option<T> {
    let r = RUNTIME.lock().ok()?;
    let e = r.entries.get(id)?;
    (e.owner == owner
        && crate::host::webview_owner::key(id) == owner
        && r.current(id, e.incarnation))
    .then(|| f(e.incarnation))
}
pub(super) fn document_ready(id: &str, incarnation: u64, document: u64) -> bool {
    let mut r = RUNTIME.lock().unwrap();
    let Some(e) = r.entries.get(id) else {
        return false;
    };
    if !r.current(id, incarnation)
        || e.owner != crate::host::webview_owner::key(id)
        || !crate::host::webview_state::accepts_document(&e.owner, document)
    {
        return false;
    }
    r.proof(id, incarnation, true, false, Instant::now());
    true
}
pub(super) fn created(id: &str, token: u64, browser: Browser) -> Result<bool, Browser> {
    RUNTIME
        .lock()
        .unwrap()
        .created(id, token, browser, Instant::now())
}
pub(super) fn pending_scale(id: &str) {
    if let Some(e) = RUNTIME.lock().unwrap().entries.get_mut(id) {
        e.notify = true;
    }
}
pub(super) fn accelerated(id: &str) -> bool {
    RUNTIME
        .lock()
        .unwrap()
        .entries
        .get(id)
        .is_some_and(|e| e.accelerated)
}
pub(super) fn exhausted(id: &str) -> bool {
    RUNTIME
        .lock()
        .unwrap()
        .entries
        .get(id)
        .is_some_and(|e| e.phase == Phase::Failed)
}
pub(super) fn ready(id: &str) -> bool {
    RUNTIME
        .lock()
        .unwrap()
        .entries
        .get(id)
        .is_some_and(|e| e.phase == Phase::Ready)
}
pub(super) fn proof(id: &str, token: u64, js: bool, frame: bool) {
    RUNTIME
        .lock()
        .unwrap()
        .proof(id, token, js, frame, Instant::now());
}
pub(super) fn changed(id: &str) -> bool {
    let revision = crate::ui::chat_webview::html_rev(id);
    RUNTIME
        .lock()
        .unwrap()
        .changed(id, revision, Instant::now())
}
pub(super) fn failed(id: &str, token: u64) {
    let browser = {
        let mut r = RUNTIME.lock().unwrap();
        if !r.current(id, token) {
            return;
        }
        let browser = r.failure(id, token, Instant::now());
        forget_rendering(id);
        browser
    };
    close_handle(browser);
    super::repaint_requested();
}
pub(super) fn watchdog() {
    let overdue = RUNTIME.lock().unwrap().overdue(Instant::now());
    for (id, token) in overdue {
        failed(&id, token);
    }
    if RUNTIME
        .lock()
        .unwrap()
        .entries
        .values()
        .any(|e| e.phase == Phase::Retry && e.retry_due(Instant::now()))
    {
        super::repaint_requested();
    }
    for id in ids() {
        if accelerated(&id)
            && super::blank_probe::is_blank(&id)
            && let Some(token) = token(&id)
        {
            failed(&id, token);
        }
    }
}
/// Выполнить JS в странице вью (расширение → страница).
pub(crate) fn execute_script(id: &str, js: &str) {
    let js = js.to_string();
    super::input::on_browser(id, move |host| {
        if let Some(frame) = host.browser().and_then(|b| b.main_frame()) {
            // Адрес скрипта обязателен: с пустым (NULL) местом вызова CEF
            // валит процесс без паники — ловилось на первой же доставке
            // сообщения странице.
            let url: cef::CefString = "kamin://deliver".into();
            frame.execute_java_script(Some(&js.as_str().into()), Some(&url), 0);
        }
    });
}

/// Шаг назад по истории вью.
pub(crate) fn go_back(id: &str) {
    super::input::on_browser(id, |host| {
        if let Some(browser) = host.browser() {
            browser.go_back();
        }
    });
}

/// Шаг вперёд по истории вью.
pub(crate) fn go_forward(id: &str) {
    super::input::on_browser(id, |host| {
        if let Some(browser) = host.browser() {
            browser.go_forward();
        }
    });
}

/// Открыть инструменты разработчика отдельным окном.
pub(crate) fn open_devtools(id: &str) {
    super::input::on_browser(id, |host| {
        let info = cef::WindowInfo {
            bounds: cef::Rect {
                x: 100,
                y: 100,
                width: 1200,
                height: 800,
            },
            ..Default::default()
        };
        host.show_dev_tools(Some(&info), None, None, None);
    });
}

/// Открыть в существующем вью другой адрес.
pub(crate) fn navigate(id: &str, url: &str) {
    let url = url.to_string();
    super::input::on_browser(id, move |host| {
        if let Some(frame) = host.browser().and_then(|b| b.main_frame()) {
            frame.load_url(Some(&url.as_str().into()));
        }
    });
}

/// Перечитать страницу вью: HTML отдаст обработчик схемы.
pub(crate) fn reload(id: &str) {
    super::input::on_browser(id, |host| {
        if let Some(browser) = host.browser() {
            browser.reload_ignore_cache();
        }
    });
}

pub(crate) fn exists(id: &str) -> bool {
    handle(id).is_some()
}
#[cfg(test)]
fn claimed(id: &str) -> bool {
    token(id).is_some()
}
pub(crate) fn open(id: &str, url: &str, width: i32, height: i32, scale: f32) {
    if !super::process::is_live() {
        return;
    }
    let owner = crate::host::webview_owner::key(id);
    let revision = crate::ui::chat_webview::html_rev(id);
    let incarnation = {
        let mut r = RUNTIME.lock().unwrap();
        if r.entries.get(id).is_some_and(|e| e.owner != owner) {
            let old = r.dispose(id);
            forget_instance(id);
            drop(r);
            close_handle(old);
            r = RUNTIME.lock().unwrap();
        }
        let Some(token) = r.request(id, &owner, revision, super::sw_mode(), Instant::now()) else {
            return;
        };
        token
    };
    super::browser_size::set_wanted(id, width, height, scale);
    let accelerated = accelerated(id);
    let mut client = super::browser_client::create(id, incarnation);
    let window_info = WindowInfo {
        windowless_rendering_enabled: 1,
        // В software-режиме (RDP) общие текстуры выключены: с ними CEF без
        // GPU-композитинга не шлёт кадры вовсе (см. `web::sw_mode`). Иначе
        // кадр — готовой текстурой D3D11 (`on_accelerated_paint`).
        shared_texture_enabled: accelerated.into(),
        // Кадр рисует САМ Chromium — по факту изменений на странице.
        //
        // Пробовал «кадр только по нашему запросу»: запрос уходил из
        // отрисовки, приход кадра просил перерисовку, та — новый запрос.
        // Получился круг на полной скорости, окно захлёбывалось и переставало
        // отзываться на ресайз. Здесь же круга нет: статичная страница кадров
        // не шлёт, а изменения (в том числе ресайз) их порождают сами.
        external_begin_frame_enabled: 0,
        ..Default::default()
    };
    // При внешнем begin-frame `windowless_frame_rate` игнорируется — темп
    // задаём мы (документация CEF, подтверждено демо cef-mixer).
    let settings = BrowserSettings {
        // 120: на ресайзе каждый кадр дорог, а на статичной странице Chromium
        // кадров всё равно не шлёт — простой это не греет. Под RDP кадр = сеть,
        // но требование юзера — плавность скролла чата «как Chrome»: Chrome под
        // RDP рендерит 60 — ставим те же 60, лаг ввода снимают глушённые
        // ФОНОВЫЕ анимации, не кап интерактивных кадров (оценивается при
        // создании вью; сменился транспорт — новые вью получат новый темп).
        windowless_frame_rate: super::diag_why::frame_rate(id),
        // Непрозрачный фон под цвет карточки. Пока Chromium не перевёрстывал
        // страницу под новый размер, незакрытая часть кадра приходит
        // прозрачной — и рисовалась ЧЁРНОЙ полосой (видно на быстром драге).
        // С этим фоном полоса совпадает с карточкой и в глаза не бросается.
        background_color: 0xFF1E1E2E,
        ..Default::default()
    };
    // АСИНХРОННО: синхронный вариант требует потока CEF, а он теперь свой
    // (`process.rs`). Ссылку на браузер отдаст `on_after_created`.
    let ok = browser_host_create_browser(
        Some(&window_info),
        Some(&mut client),
        Some(&url.into()),
        Some(&settings),
        None,
        None,
    );
    if ok != 1 {
        eprintln!("[cef] заказ браузера вью {id} отклонён");
        failed(id, incarnation);
    }
}

pub(crate) fn handle(id: &str) -> Option<Browser> {
    RUNTIME.lock().ok()?.entries.get(id)?.browser.clone()
}
pub(super) fn handle_current(id: &str, token: u64) -> Option<Browser> {
    let r = RUNTIME.lock().ok()?;
    if !r.current(id, token) {
        return None;
    }
    r.entries.get(id)?.browser.clone()
}
pub(crate) fn ids() -> Vec<String> {
    RUNTIME.lock().unwrap().entries.keys().cloned().collect()
}
fn close_handle(browser: Option<Browser>) {
    if let Some(browser) = browser {
        super::input::run_on_cef(move || {
            if let Some(host) = browser.host() {
                host.close_browser(1);
            }
        });
    }
}
fn forget_rendering(id: &str) {
    super::forget_messages(id);
    super::shared_texture::forget_view(id);
    super::copy_frame::forget_renderer(id);
    super::frames::forget_view(id);
    super::popup::forget_view(id);
    super::cursors::forget_view(id);
    super::blank_probe::forget_view(id);
}
fn forget_instance(id: &str) {
    forget_rendering(id);
    super::copy_frame::forget_view(id);
}
pub(crate) fn close(id: &str) {
    let browser = {
        let mut r = RUNTIME.lock().unwrap();
        let browser = r.suspend(id);
        forget_rendering(id);
        super::browser_size::forget(id);
        browser
    };
    close_handle(browser);
}
pub(crate) fn dispose(id: &str) {
    let browser = {
        let mut r = RUNTIME.lock().unwrap();
        super::element_registry::forget(id);
        super::drag::forget(id);
        crate::probe::registry::forget(id);
        super::lifecycle::forget(id);
        let browser = r.dispose(id);
        forget_instance(id);
        super::browser_size::forget(id);
        browser
    };
    close_handle(browser);
}
/// Идентичность запроса проверяется по живому CEF browser, не по URL страницы.
pub(super) fn request_view(browser: &Browser) -> Option<(String, String, u64)> {
    let identifier = browser.identifier();
    let runtime = RUNTIME.lock().ok()?;
    runtime.entries.iter().find_map(|(id, e)| {
        (runtime.current(id, e.incarnation)
            && e.browser
                .as_ref()
                .is_some_and(|b| b.identifier() == identifier))
        .then(|| (id.clone(), e.owner.clone(), e.incarnation))
    })
}

/// Поздняя очистка старого проекта не затрагивает новый экземпляр с тем же id.
pub(crate) fn dispose_owner(id: &str, owner: &str) {
    let browser = {
        let mut runtime = RUNTIME.lock().unwrap();
        if runtime.entries.get(id).is_none_or(|e| e.owner != owner) {
            return;
        }
        let browser = runtime.dispose(id);
        super::lifecycle::forget(id);
        super::element_registry::forget(id);
        super::drag::forget(id);
        crate::probe::registry::forget(id);
        forget_instance(id);
        super::browser_size::forget(id);
        browser
    };
    close_handle(browser);
}
#[cfg(test)]
#[path = "browser_tests.rs"]
mod tests;
