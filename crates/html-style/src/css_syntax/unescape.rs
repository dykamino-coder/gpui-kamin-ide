//! Раскрытие экранирования имён по CSS Syntax §4.3.7.

pub fn unescape(name: &str) -> String {
    if !name.contains('\\') {
        return name.to_string();
    }
    let mut out = String::with_capacity(name.len());
    let mut it = name.chars().peekable();
    while let Some(ch) = it.next() {
        if ch != '\\' {
            out.push(ch);
            continue;
        }
        let mut hex = String::new();
        while hex.len() < 6 {
            match it.peek() {
                Some(c) if c.is_ascii_hexdigit() => {
                    hex.push(*c);
                    it.next();
                }
                _ => break,
            }
        }
        if hex.is_empty() {
            // Экранирован обычный знак — он и остаётся, уже без особого
            // значения. Перевод строки экранировать нельзя, но в имени его и
            // не бывает.
            if let Some(c) = it.next() {
                out.push(c);
            }
            continue;
        }
        // Один пробел после цифр — ограничитель кода, а не часть имени.
        if it.peek().is_some_and(|c| c.is_whitespace()) {
            it.next();
        }
        match u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
            // Нулевой знак и суррогаты заменяются знаком замены (§4.3.7).
            Some(c) if c != '\u{0}' => out.push(c),
            _ => out.push('\u{fffd}'),
        }
    }
    out
}

pub fn decode_string(text: &str) -> String {
    if !text.contains('\\') {
        return text.to_string();
    }
    // Экранированный перевод строки внутри строки CSS — ПРОДОЛЖЕНИЕ, а не
    // знак: CSS 2.1 §4.1.3 «the newline itself has to be escaped with a
    // backslash (\). The newline is subsequently removed from the string»
    // (css-syntax-3 §4.3.5: newline после `\` потребляется). `css::unescape`
    // общий с именами и оставлял `\n`; в `white-space: pre` он становился
    // жёстким разрывом, и кошка `content-173` рвалась лишними строками.
    // Остальные экранирования уходят в `unescape` как есть; `\` в конце
    // строки (EOF) пропадает.
    let mut joined = String::with_capacity(text.len());
    let mut it = text.chars().peekable();
    while let Some(ch) = it.next() {
        if ch != '\\' {
            joined.push(ch);
            continue;
        }
        match it.next() {
            Some('\n') | Some('\u{c}') => {}
            Some('\r') => {
                if it.peek() == Some(&'\n') {
                    it.next();
                }
            }
            Some(c) => {
                joined.push('\\');
                joined.push(c);
            }
            None => {}
        }
    }
    unescape(&joined)
}
