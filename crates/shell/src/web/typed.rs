//! Печатный символ в страницу: ASCII — событием CHAR, остальное — IME-композицией.
//!
//! CEF на Windows собирает CHAR-событие из ОДНОГО поля: `windows_key_code`
//! становится и символом (`ui::KeyEvent::FromCharacter`), и кодом клавиши
//! (`KeyboardCodeForWindowsKeyCode` — `static_cast` в 8-битный `KeyboardCode`);
//! поле `character` при этом не читается. Для ASCII оба прочтения совпадают с
//! настоящим WM_CHAR. Для остального код клавиши — мусор из младшего байта
//! символа: «Л» (U+041B) превращается в VKEY_ESCAPE, и слой Chrome гасит
//! «Escape» до рендерера — страница видела keydown, но не keypress, а заглавная
//! Л не печаталась нигде, от композера чата до консоли на xterm.js. У «Д»
//! (U+0414) младший байт — VK_CAPITAL, безобидный; из русских заглавных
//! страдает только Л, из чешских — ě.
//!
//! Композиция — штатный путь любого нелатинского ввода в OSR (так cefclient
//! отдаёт результат IME): `ime_set_composition` + `ime_commit_text` дают
//! compositionstart/end и input, которые понимают и textarea, и xterm.js. Один
//! `ime_commit_text` без композиции xterm.js 5.5 отбрасывает: `input` после
//! увиденного keydown он считает эхом keypress, которого не будет.

/// Как доставить символ.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Delivery {
    /// KEYEVENT_CHAR: код клавиши и символ совпадают, keypress приходит.
    Char,
    /// IME-композиция: символ не зависит от 8-битного кода клавиши.
    Composition,
}

/// ASCII — CHAR, остальное — композиция (см. шапку модуля).
pub(crate) fn delivery(ch: char) -> Delivery {
    if ch.is_ascii() {
        Delivery::Char
    } else {
        Delivery::Composition
    }
}

/// Доставить печатный символ в страницу `id` тем путём, что выбрал [`delivery`].
pub(crate) fn send(id: &str, ch: char, mods: u32) {
    match delivery(ch) {
        Delivery::Char => send_char(id, ch, mods),
        Delivery::Composition => commit_composition(id, ch),
    }
}

/// A character with no key press of its own: dictation, a text expander, the
/// emoji panel. After a key that the page has handled Chromium drops the next
/// lone CHAR, and Backspace or an arrow leaves it in that state. So each such
/// character comes with the key Windows names for this text.
pub(crate) fn send_without_key(id: &str, ch: char) {
    if delivery(ch) == Delivery::Composition {
        return commit_composition(id, ch);
    }
    for event in packet(ch) {
        super::held::key(id, event);
    }
}

fn packet(ch: char) -> [cef::KeyEvent; 3] {
    const VK_PACKET: i32 = 0xE7;
    let key = |up| super::keyboard::event(VK_PACKET, 0, up);
    [key(false), char_event(ch, 0), key(true)]
}

/// Text of one line that has waited for this page (`held.rs`).
pub(super) fn put(host: &cef::BrowserHost, text: &str) {
    use cef::ImplBrowserHost;
    let text: Vec<_> = text.chars().collect();
    for run in text.chunk_by(|a, b| delivery(*a) == delivery(*b)) {
        match delivery(run[0]) {
            Delivery::Composition => compose(host, &run.iter().collect::<String>()),
            Delivery::Char => (run.iter().flat_map(|ch| packet(*ch)))
                .for_each(|event| host.send_key_event(Some(&event))),
        }
    }
}

/// KEYEVENT_CHAR: `windows_key_code` = код символа, как у WM_CHAR — из него CEF
/// и возьмёт текст (поле `character` он не читает, см. шапку).
fn send_char(id: &str, ch: char, mods: u32) {
    super::held::key(id, char_event(ch, mods));
}

fn char_event(ch: char, mods: u32) -> cef::KeyEvent {
    use cef::sys::cef_key_event_type_t as T;
    use cef::{KeyEvent, KeyEventType};
    let code = ch as u32 as u16;
    KeyEvent {
        size: std::mem::size_of::<cef::sys::_cef_key_event_t>(),
        type_: KeyEventType::from(T::KEYEVENT_CHAR),
        modifiers: mods,
        windows_key_code: code as i32,
        native_key_code: 0,
        is_system_key: 0,
        character: code,
        unmodified_character: code,
        focus_on_editable_field: 0,
    }
}

/// Вставить символ композицией: поставить и сразу подтвердить. Диапазон
/// замены — `CefRange::InvalidRange()`, а не NULL: C-обёртка CEF проверяет
/// byref-параметры и с NULL молча выходит.
fn commit_composition(id: &str, ch: char) {
    let text = ch.to_string();
    super::held::text(id, super::held::Said::Whole(text.clone()), move |host| {
        compose(host, &text);
    });
}

fn compose(host: &cef::BrowserHost, text: &str) {
    use cef::ImplBrowserHost;
    let s = cef::CefString::from(text);
    let none = cef::Range {
        from: u32::MAX,
        to: u32::MAX,
    };
    let end = text.encode_utf16().count() as u32;
    let caret = cef::Range { from: end, to: end };
    host.ime_set_composition(Some(&s), None, Some(&none), Some(&caret));
    host.ime_commit_text(Some(&s), Some(&none), 0);
}

#[cfg(test)]
mod tests {
    use super::{Delivery, delivery};

    #[test]
    fn ascii_keeps_char_event() {
        for ch in ['a', 'K', '7', ' ', '\r', '\t', '~'] {
            assert_eq!(delivery(ch), Delivery::Char, "{ch:?}");
        }
    }

    #[test]
    fn non_ascii_goes_through_composition() {
        // Л (U+041B): младший байт 0x1B = VK_ESCAPE — сам инцидент.
        // ě (U+011B): тот же байт в чешской раскладке.
        // Д (U+0414): печаталась и раньше, но идёт тем же путём — правило
        // не зависит от того, какой именно VK получился из символа.
        for ch in ['Л', 'ě', 'Д', 'л', '€', '中'] {
            assert_eq!(delivery(ch), Delivery::Composition, "{ch:?}");
        }
    }
}
