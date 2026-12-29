//! What the program does to a page: history, reload, address, scripts.

use super::browsers;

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
