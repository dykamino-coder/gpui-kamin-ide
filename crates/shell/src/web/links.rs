//! Куда ведёт ссылка, которой нужна новая вкладка или окно.
//!
//! Страница рисуется внутри нашего окна, своего окна у новой вкладки нет: CEF
//! открыл бы голое системное окно вне приложения. Поэтому панель «Web» открывает
//! адрес у себя, а страницы расширений отдают его браузеру системы — их
//! собственный документ уходить по ссылке не должен.

/// Вью панели «Web» файловой колонки.
const BROWSER: &str = "browser";

#[derive(Debug, PartialEq, Eq)]
enum Target {
    SameView,
    System,
    Nowhere,
}

/// Без действия человека новое окно не открываем: это всплывающая реклама.
fn target(view: &str, url: &str, by_person: bool) -> Target {
    let scheme = url.split_once(':').map(|(scheme, _)| scheme);
    let is = |name: &str| scheme.is_some_and(|s| s.eq_ignore_ascii_case(name));
    let web = is("http") || is("https");
    match () {
        () if !by_person => Target::Nowhere,
        () if web && view == BROWSER => Target::SameView,
        () if web || is("mailto") => Target::System,
        () => Target::Nowhere,
    }
}

/// Страница просит новое окно (`target=_blank`, `window.open`).
pub(super) fn open_popup(view: &str, url: &str, by_person: bool) {
    match target(view, url, by_person) {
        Target::SameView => super::browser_actions::navigate(view, url),
        Target::System => open_in_system(url),
        Target::Nowhere => {}
    }
}

/// Ctrl+клик и средняя кнопка. `true` — страница остаётся на месте; панель
/// «Web» открывает адрес сама, как обычную ссылку.
pub(super) fn open_beside(view: &str, url: &str, by_person: bool) -> bool {
    if view == BROWSER {
        return false;
    }
    open_popup(view, url, by_person);
    true
}

fn open_in_system(url: &str) {
    let url = url.to_owned();
    // Запуск обработчика может ждать систему, а мы на потоке CEF.
    std::thread::spawn(move || {
        if let Err(error) = open::that_detached(&url) {
            super::startup_log(format!("[web] system browser did not open: {error}"));
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{Target, open_beside, target};

    #[test]
    fn a_new_window_stays_in_the_web_pane_and_leaves_extension_pages() {
        let url = "https://example.org/a";
        assert_eq!(target("browser", url, true), Target::SameView);
        assert_eq!(target("bridge", url, true), Target::System);
        assert_eq!(
            target("browser", "MAILTO:a@example.org", true),
            Target::System
        );
    }

    #[test]
    fn popups_without_a_click_and_local_schemes_open_nothing() {
        assert_eq!(
            target("browser", "https://example.org/", false),
            Target::Nowhere
        );
        for url in [
            "file:///C:/a.exe",
            "kamin://x",
            "javascript:1",
            "about:blank",
            "",
        ] {
            assert_eq!(target("bridge", url, true), Target::Nowhere, "{url}");
        }
    }

    #[test]
    fn ctrl_click_never_navigates_an_extension_page() {
        assert!(open_beside("bridge", "file:///C:/a.html", true));
        assert!(!open_beside("browser", "https://example.org/", true));
    }
}
