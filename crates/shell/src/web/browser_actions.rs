//! Команды действующему браузеру. CEF вызывается через очередь его потока.
use cef::*;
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
    before_navigation(id, |host| {
        if let Some(browser) = host.browser() {
            browser.go_back();
        }
    });
}

/// Шаг вперёд по истории вью.
pub(crate) fn go_forward(id: &str) {
    before_navigation(id, |host| {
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
    before_navigation(id, move |host| {
        if let Some(frame) = host.browser().and_then(|b| b.main_frame()) {
            frame.load_url(Some(&url.as_str().into()));
        }
    });
}

/// Перечитать страницу вью: HTML отдаст обработчик схемы.
pub(crate) fn reload(id: &str) {
    before_navigation(id, |host| {
        if let Some(browser) = host.browser() {
            browser.reload_ignore_cache();
        }
    });
}

fn before_navigation(id: &str, action: impl FnOnce(&BrowserHost) + Send + 'static) {
    let id = id.to_string();
    super::handoff::before(&id.clone(), move || super::input::on_browser(&id, action));
}
