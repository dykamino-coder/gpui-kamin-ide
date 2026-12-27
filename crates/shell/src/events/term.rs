//! События терминалов и встроенных веб-представлений.

#[derive(Clone)]
pub enum TermEvent {
    /// HTML вью готов — кладём в стор, страницу отдаёт `web/scheme.rs`.
    WebviewHtml(String, String),
    /// Поставщик удалён: очистить HTML и бюджет resolve независимо от видимости.
    WebviewForgotten(String),
    /// probe: исчерпать бюджет resolve вью — терминальная карточка Retry.
    /// Иначе состояние не снять кадром: оно приходит через 45 попыток.
    ForceViewLoadError(String),
    /// Кнопка Retry на терминальной ошибке загрузки вебвью-панели: сбросить
    /// бюджет resolve и запросить вью заново (`onRetry` оригинала).
    RetryView(String),
    /// CEF не поднялся: перезапуск приложения ради
    /// веб-панелей. `true` — кнопка Restart, `false` — профиль освободился.
    RestartForWeb(bool),
    /// Терминал: новые данные в grid (перерисовать).
    TermWakeup {
        id: u64,
        title: bool,
    },
    TermError {
        id: u64,
        op: &'static str,
        message: String,
    },
    /// Шелл завершился (`id` — `TermSession::id`).
    TermExited {
        id: u64,
        code: u32,
        elapsed: std::time::Duration,
    },
    /// Запустить завершившийся шелл заново на том же месте.
    TermRestart(u64),
    /// Программа в терминале положила текст в буфер обмена (OSC 52).
    TermClipboard(String),
    /// Background profile snapshots changed; request a frame even without PTY output.
    TermProfilesChanged,
    /// Render requested a visible terminal; create its PTY outside render.
    TermEnsureShell,
    /// Байты в PTY извне UI (probe-верификация терминала)
    TermInput(String),
    /// Новый шелл по id профиля («+» дропдаун)
    TermNew(String),
    /// Скролл вьюпорта (probe-верификация скроллбэка)
    TermScroll(i32),
    /// Первый ipc-inbound от вебвью: скрипт жив → показать wv2 (chat-cover).
    WebviewAlive(String),
    /// Шевроны тулбара терминала: сдвиг окна видимых табов (+1/-1).
    TermTabScroll(i32),
    /// Star в пикере профилей: сделать шелл дефолтным (persist).
    TermSetDefaultShell(String),
    TermPaste(u64),
    TermSkipPasteWarning(bool),
    TermSelect(u64),
    TermClose(u64),
    ToggleTermMenu,
    /// Выполнить JS в composition-вью (probe wvjs → UI-поток: COM STA).
    WvJs(String, String),
}
