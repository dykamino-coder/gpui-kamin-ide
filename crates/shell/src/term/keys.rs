//! Клавиши терминала: keystroke → байты для PTY (раскладка xterm).
//!
//! Чего терминал не кодирует (`None`), то всплывает к окну: Ctrl+Shift+буква и
//! сочетания с Win остаются приложению.

use alacritty_terminal::term::TermMode;
use gpui::{Keystroke, Modifiers};

const ESC: u8 = 0x1b;

/// Клавиша gpui → байты PTY. `mode` нужен стрелкам: vim и less включают
/// application cursor mode и ждут `ESC O A` вместо `ESC [ A`.
pub fn encode(ks: &Keystroke, mode: TermMode) -> Option<Vec<u8>> {
    let m = ks.modifiers;
    if m.platform {
        return None;
    }
    if let Some(bytes) = named(ks.key.as_str(), m, mode) {
        return Some(bytes);
    }
    let typed = ks.key_char.as_deref().filter(|c| !c.is_empty());
    // AltGr приходит как Ctrl+Alt с готовым символом раскладки.
    if m.control == m.alt
        && let Some(text) = typed
    {
        return Some(text.as_bytes().to_vec());
    }
    if m.control {
        if m.shift {
            return None;
        }
        let code = control_code(latin(&ks.key)?)?;
        return Some(if m.alt { vec![ESC, code] } else { vec![code] });
    }
    if m.alt {
        let shifted = |c: char| if m.shift { c.to_ascii_uppercase() } else { c };
        let c = latin(&ks.key).map(shifted)?;
        return Some(vec![ESC, u8::try_from(c).ok()?]);
    }
    None
}

/// Клавиши без символа. Параметр модификаторов xterm: 1 + shift·1 + alt·2 + ctrl·4.
fn named(key: &str, m: Modifiers, mode: TermMode) -> Option<Vec<u8>> {
    let param = 1 + u8::from(m.shift) + 2 * u8::from(m.alt) + 4 * u8::from(m.control);
    let letter = |c: char, application: bool| {
        if param > 1 {
            format!("\x1b[1;{param}{c}")
        } else if application {
            format!("\x1bO{c}")
        } else {
            format!("\x1b[{c}")
        }
    };
    let tilde = |n: u8| {
        if param > 1 {
            format!("\x1b[{n};{param}~")
        } else {
            format!("\x1b[{n}~")
        }
    };
    let alt = |c: &str| {
        if m.alt {
            format!("\x1b{c}")
        } else {
            c.to_string()
        }
    };
    let app = mode.contains(TermMode::APP_CURSOR);
    let seq = match key {
        "enter" => alt("\r"),
        "escape" => alt("\x1b"),
        "backspace" => alt(if m.control { "\x08" } else { "\x7f" }),
        "tab" if m.control => return None,
        "tab" if m.shift => "\x1b[Z".into(),
        "tab" => alt("\t"),
        "space" if m.control => alt("\0"),
        "up" => letter('A', app),
        "down" => letter('B', app),
        "right" => letter('C', app),
        "left" => letter('D', app),
        "home" => letter('H', app),
        "end" => letter('F', app),
        "insert" => tilde(2),
        "delete" => tilde(3),
        "pageup" => tilde(5),
        "pagedown" => tilde(6),
        "f1" => letter('P', true),
        "f2" => letter('Q', true),
        "f3" => letter('R', true),
        "f4" => letter('S', true),
        _ => tilde(function_code(key)?),
    };
    Some(seq.into_bytes())
}

/// F5…F20: номера xterm идут с пропусками.
fn function_code(key: &str) -> Option<u8> {
    const CODES: [u8; 16] = [
        15, 17, 18, 19, 20, 21, 23, 24, 25, 26, 28, 29, 31, 32, 33, 34,
    ];
    let n: usize = key.strip_prefix('f')?.parse().ok()?;
    CODES.get(n.checked_sub(5)?).copied()
}

/// Управляющий код Ctrl+символ.
fn control_code(c: char) -> Option<u8> {
    Some(match c {
        'a'..='z' => c as u8 - b'a' + 1,
        '@' | '2' => 0x00,
        '[' | '3' => 0x1b,
        '\\' | '4' => 0x1c,
        ']' | '5' => 0x1d,
        '^' | '6' => 0x1e,
        '_' | '-' | '7' | '/' => 0x1f,
        '?' | '8' => 0x7f,
        _ => return None,
    })
}

/// Латинский символ клавиши при любой раскладке: Ctrl+С (кириллица) — это
/// та же клавиша, что и Ctrl+C.
pub(crate) fn latin(key: &str) -> Option<char> {
    let mut chars = key.chars();
    let c = chars.next().filter(|_| chars.next().is_none())?;
    if c.is_ascii() {
        return Some(c.to_ascii_lowercase());
    }
    latin_of_vk(crate::web::char_vk(key)?)
}

fn latin_of_vk(vk: i32) -> Option<char> {
    Some(match vk {
        0x30..=0x39 | 0x41..=0x5a => char::from(vk as u8).to_ascii_lowercase(),
        0xba => ';',
        0xbb => '=',
        0xbc => ',',
        0xbd => '-',
        0xbe => '.',
        0xbf => '/',
        0xc0 => '`',
        0xdb => '[',
        0xdc => '\\',
        0xdd => ']',
        0xde => '\'',
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sent(key: &'static str) -> Option<String> {
        sent_in(key, TermMode::NONE)
    }

    fn sent_in(key: &'static str, mode: TermMode) -> Option<String> {
        let bytes = encode(&Keystroke::parse(key).unwrap(), mode)?;
        Some(String::from_utf8(bytes).unwrap())
    }

    #[test]
    fn navigation_keys_carry_their_modifiers() {
        for (key, want) in [
            ("up", "\x1b[A"),
            ("ctrl-right", "\x1b[1;5C"),
            ("shift-end", "\x1b[1;2F"),
            ("ctrl-alt-shift-left", "\x1b[1;8D"),
            ("insert", "\x1b[2~"),
            ("ctrl-delete", "\x1b[3;5~"),
            ("f1", "\x1bOP"),
            ("shift-f4", "\x1b[1;2S"),
            ("f5", "\x1b[15~"),
            ("f12", "\x1b[24~"),
            ("shift-tab", "\x1b[Z"),
            ("alt-enter", "\x1b\r"),
            ("ctrl-backspace", "\x08"),
        ] {
            assert_eq!(sent(key).as_deref(), Some(want), "{key}");
        }
    }

    #[test]
    fn application_cursor_mode_changes_plain_arrows_only() {
        let app = TermMode::APP_CURSOR;
        assert_eq!(sent_in("up", app).as_deref(), Some("\x1bOA"));
        assert_eq!(sent_in("home", app).as_deref(), Some("\x1bOH"));
        assert_eq!(sent_in("ctrl-up", app).as_deref(), Some("\x1b[1;5A"));
    }

    #[test]
    fn characters_control_codes_and_meta() {
        for (key, want) in [
            ("a->a", "a"),
            ("shift-a->A", "A"),
            ("ctrl-alt-q->@", "@"),
            ("ctrl-c", "\x03"),
            ("ctrl-[", "\x1b"),
            ("ctrl-space", "\0"),
            ("ctrl-/", "\x1f"),
            ("alt-b->b", "\x1bb"),
            ("alt-shift-b->B", "\x1bB"),
            ("ctrl-alt-c", "\x1b\x03"),
        ] {
            assert_eq!(sent(key).as_deref(), Some(want), "{key}");
        }
    }

    #[test]
    fn window_shortcuts_are_left_to_the_window() {
        for key in ["ctrl-shift-f", "ctrl-`", "ctrl-tab", "cmd-c", "f24", "menu"] {
            assert_eq!(sent(key), None, "{key}");
        }
    }

    #[test]
    fn a_layout_key_is_its_latin_neighbour() {
        assert_eq!(latin_of_vk(0x43), Some('c'));
        assert_eq!(latin_of_vk(0xdb), Some('['));
        assert_eq!(latin("C"), Some('c'));
        assert_eq!(latin("enter"), None);
    }
}
