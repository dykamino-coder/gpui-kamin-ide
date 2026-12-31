//! Клавиши в страницу: коды для сочетаний и текст для ввода.

#[cfg(feature = "probe")]
use super::input::on_browser;
use super::input::{FLAG_ALT_GR, FLAG_SHIFT, modifiers};
use super::key_codes::{char_vk, windows_key_code};
#[cfg(feature = "probe")]
use cef::ImplBrowserHost;

/// Клавиша в страницу.
///
/// Каждой клавише — ПОЛНАЯ пара RAWKEYDOWN/KEYUP с кодом Windows: страницы
/// слушают keydown (xterm.js в консоли Bridge живёт только им), а Ctrl+C/V/X/A
/// внутри Chromium срабатывают тоже по keydown с кодом буквы. Печатные символы
/// вдобавок доставляются текстом: ASCII — событием CHAR (keypress/input),
/// остальное — IME-композицией, потому что CEF выводит код клавиши CHAR из
/// самого символа и для «Л» получает Escape (`typed.rs`). С зажатым Ctrl/Alt
/// текст не шлём: символа там нет, есть сочетание. AltGr Windows сообщает как
/// Ctrl+Alt, но символ у него есть: «@» и «€» — это текст, а не сочетание.
pub(crate) fn key(id: &str, keystroke: &gpui::Keystroke, up: bool) {
    let mods = code(id, keystroke, up);
    if !up {
        text(id, keystroke, mods);
    }
}

/// Только код клавиши; возвращает флаги модификаторов.
pub(super) fn code(id: &str, keystroke: &gpui::Keystroke, up: bool) -> u32 {
    let alt_gr = is_alt_gr(keystroke);
    let mods = if alt_gr {
        let shift = keystroke.modifiers.shift;
        FLAG_ALT_GR | if shift { FLAG_SHIFT } else { 0 }
    } else {
        modifiers(&keystroke.modifiers, None)
    };
    let vk = windows_key_code(&keystroke.key)
        .or_else(|| keystroke.key_char.as_deref().and_then(char_vk))
        .or_else(|| char_vk(&keystroke.key));
    if let Some(vk) = vk {
        press(id, vk, mods, up);
    }
    mods
}

/// One RAWKEYDOWN or KEYUP with a Windows key code.
pub(super) fn press(id: &str, vk: i32, mods: u32, up: bool) {
    use cef::sys::cef_key_event_type_t as T;
    use cef::{KeyEvent, KeyEventType};

    let event = KeyEvent {
        size: std::mem::size_of::<cef::sys::_cef_key_event_t>(),
        type_: KeyEventType::from(if up {
            T::KEYEVENT_KEYUP
        } else {
            T::KEYEVENT_RAWKEYDOWN
        }),
        modifiers: mods,
        windows_key_code: vk,
        native_key_code: 0,
        is_system_key: 0,
        character: 0,
        unmodified_character: 0,
        focus_on_editable_field: 0,
    };
    super::held::key(id, event);
}

fn text(id: &str, keystroke: &gpui::Keystroke, mods: u32) {
    // Печатный символ: только на нажатии и без Ctrl/Alt. Пробел — «именованная»
    // клавиша gpui (key="space", key_char=None): без явной ветки CHAR не
    // отправлялся вовсе, и страница не получала keypress/input — «спейс не
    // доходит» в чат (жалоба юзера, обе машины).
    let named = match keystroke.key.as_str() {
        "space" => " ",
        // Enter/Tab — именованные клавиши без key_char, а textarea вставляет
        // \n и \t только на CHAR-событии: без него Shift+Enter не давал новую
        // строку, Tab не доходил (тот же класс, что «спейс не доходит»).
        // preventDefault на keydown в странице подавляет вставку от CHAR —
        // обычный Enter-отправка в чате не ломается.
        "enter" => "\r",
        "tab" => "\t",
        _ => "",
    };
    let shortcut = keystroke.modifiers.control || keystroke.modifiers.alt;
    if shortcut && !is_alt_gr(keystroke) {
        return;
    }
    for ch in keystroke.key_char.as_deref().unwrap_or(named).chars() {
        // GPUI names the text of a simulated Enter "\n"; a page knows it as "\r".
        let ch = if ch == '\n' { '\r' } else { ch };
        if !ch.is_control() || ch == '\r' || ch == '\t' {
            super::typed::send(id, ch, mods);
        }
    }
}

/// Ctrl+Alt вместе с символом — это AltGr: у сочетания символа нет.
fn is_alt_gr(keystroke: &gpui::Keystroke) -> bool {
    keystroke.modifiers.control && keystroke.modifiers.alt && keystroke.key_char.is_some()
}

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
    self::key(id, &keystroke, false);
    self::key(id, &keystroke, true);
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
    use cef::{KeyEvent, KeyEventType};
    let flags = modifiers(
        &gpui::Modifiers {
            control: ctrl,
            shift,
            alt,
            ..Default::default()
        },
        None,
    );
    let character = ch.and_then(|s| s.encode_utf16().next()).unwrap_or(0);
    on_browser(id, move |host| {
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

#[cfg(test)]
mod tests {
    use super::is_alt_gr;

    #[test]
    fn alt_gr_is_text_and_ctrl_alt_without_a_character_is_a_shortcut() {
        let stroke = |alt, key_char: Option<&str>| gpui::Keystroke {
            modifiers: gpui::Modifiers {
                control: true,
                alt,
                ..Default::default()
            },
            key: "q".into(),
            key_char: key_char.map(Into::into),
        };
        assert!(is_alt_gr(&stroke(true, Some("@"))));
        assert!(!is_alt_gr(&stroke(true, None)));
        assert!(!is_alt_gr(&stroke(false, Some("q"))));
    }
}
