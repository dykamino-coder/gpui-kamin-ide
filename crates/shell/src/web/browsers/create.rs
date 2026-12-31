//! One CEF task per request. Even on a stalled UI thread there is no second
//! asynchronous creation left behind at each watchdog deadline.
use super::{Failure, failed};
use cef::*;
use std::time::Duration;

pub(super) fn post(id: &str, incarnation: u64, url: &str) {
    let view = id.to_owned();
    let url = url.to_owned();
    let posted = crate::web::input::run_on_cef_after(Duration::ZERO, move || {
        if crate::web::process::is_live() && super::token(&view) == Some(incarnation) {
            create(&view, incarnation, &url, super::accelerated(&view));
        }
    });
    if !posted {
        failed(id, incarnation, Failure::Creation);
    }
}

fn create(id: &str, incarnation: u64, url: &str, accelerated: bool) {
    let mut client = crate::web::browser_client::create(id, incarnation);
    let window_info = WindowInfo {
        windowless_rendering_enabled: 1,
        // В software-режиме (RDP) общие текстуры выключены: с ними CEF без
        // GPU-композитинга не шлёт кадры вовсе (см. `web::sw_mode`). Иначе
        // кадр — готовой текстурой D3D11 (`on_accelerated_paint`).
        shared_texture_enabled: accelerated.into(),
        // Chromium выдаёт кадры по изменениям страницы. Запрос из paint
        // замыкает цикл paint → CEF → repaint даже у статичной страницы.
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
        windowless_frame_rate: crate::web::diag_why::frame_rate(id),
        // Until Chromium has laid the page out for a new size, the rest of its
        // frame is this colour; a clear one would leave the text without colour.
        background_color: crate::web::page_ground::before_layout(id),
        ..Default::default()
    };
    let created = browser_host_create_browser_sync(
        Some(&window_info),
        Some(&mut client),
        Some(&url.into()),
        Some(&settings),
        None,
        None,
    );
    // OnAfterCreated installs the handle before the synchronous call returns.
    if created.is_none() || super::handle_current(id, incarnation).is_none() {
        failed(id, incarnation, Failure::Creation);
    }
}
