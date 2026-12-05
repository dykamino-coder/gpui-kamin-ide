//! Коды клавиатуры: одно преобразование для всех страниц CEF.
/// Код Windows ПЕЧАТНОЙ клавиши по её символу: латиница и цифры — напрямую,
/// остальное (кириллица, знаки) спрашиваем у раскладки `VkKeyScanW`.
pub(super) fn char_vk(text: &str) -> Option<i32> {
    let ch = text.chars().next()?;
    if text.chars().count() != 1 || ch.is_control() {
        return None;
    }
    if ch.is_ascii_alphanumeric() {
        return Some(ch.to_ascii_uppercase() as i32);
    }
    if ch == ' ' {
        return Some(0x20);
    }
    #[cfg(windows)]
    {
        let mut buf = [0u16; 2];
        let code = ch.encode_utf16(&mut buf)[0];
        // SAFETY: чистый запрос к текущей раскладке, без побочных эффектов.
        let scan = unsafe { windows::Win32::UI::Input::KeyboardAndMouse::VkKeyScanW(code) };
        if scan == -1 {
            return None;
        }
        Some((scan & 0xFF) as i32)
    }
    #[cfg(not(windows))]
    None
}

/// Коды Windows для клавиш, которые страница не получит символом.
pub(super) fn windows_key_code(key: &str) -> Option<i32> {
    Some(match key {
        "backspace" => 0x08,
        "tab" => 0x09,
        "enter" => 0x0D,
        "escape" => 0x1B,
        "space" => 0x20,
        "pageup" => 0x21,
        "pagedown" => 0x22,
        "end" => 0x23,
        "home" => 0x24,
        "left" => 0x25,
        "up" => 0x26,
        "right" => 0x27,
        "down" => 0x28,
        "insert" => 0x2D,
        "delete" => 0x2E,
        "f1" => 0x70,
        "f2" => 0x71,
        "f3" => 0x72,
        "f4" => 0x73,
        "f5" => 0x74,
        "f6" => 0x75,
        "f7" => 0x76,
        "f8" => 0x77,
        "f9" => 0x78,
        "f10" => 0x79,
        "f11" => 0x7A,
        "f12" => 0x7B,
        _ => return None,
    })
}
