//! Раскрытие экранирования имён по CSS Syntax §4.3.7.

pub fn unescape(name: &str) -> String {
    decode(name, false)
}

pub fn decode_string(text: &str) -> String {
    decode(text, true)
}

fn decode(name: &str, string: bool) -> String {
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
            // A continuation ends any preceding hexadecimal escape. Never
            // join its neighbors before tokenizing the string (CSS Syntax 4.3.5).
            match it.next() {
                Some('\r') if string => {
                    it.next_if_eq(&'\n');
                }
                Some('\n' | '\u{c}') if string => {}
                Some(c) => out.push(c),
                None => {}
            }
            continue;
        }
        if it.next_if(|c| matches!(c, ' ' | '\t' | '\r' | '\n' | '\u{c}')) == Some('\r') {
            it.next_if_eq(&'\n');
        }
        match u32::from_str_radix(&hex, 16).ok().and_then(char::from_u32) {
            // Нулевой знак и суррогаты заменяются знаком замены (§4.3.7).
            Some(c) if c != '\u{0}' => out.push(c),
            _ => out.push('\u{fffd}'),
        }
    }
    out
}
