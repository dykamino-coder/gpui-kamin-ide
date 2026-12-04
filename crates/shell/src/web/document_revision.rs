//! Сравнение ревизии документа без копирования HTML на кадре UI.
/// Менялась ли страница вью с прошлого раза. Сравниваем НОМЕР ВЕРСИИ из стора:
/// сравнение содержимого заставляло каждый кадр копировать все страницы моста.
pub(super) fn html_changed(id: &str) -> bool {
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};
    static SEEN: LazyLock<Mutex<HashMap<String, u64>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));
    let Some(rev) = crate::ui::chat_webview::html_rev(id) else {
        return false;
    };
    let Ok(mut seen) = SEEN.lock() else {
        return false;
    };
    if seen.get(id) == Some(&rev) {
        return false;
    }
    seen.insert(id.to_string(), rev);
    true
}
