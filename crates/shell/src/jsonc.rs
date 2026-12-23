//! JSON с комментариями (темы VS Code): обычный JSON того же содержания.

/// Убрать `//`, `/* */`, висячие запятые и BOM. Строки не меняются.
pub(crate) fn to_json(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.trim_start_matches('\u{feff}').chars().peekable();
    // Запятая ждёт следующего значимого символа: перед `]` и `}` её нет.
    let mut comma = false;
    while let Some(c) = chars.next() {
        match (c, chars.peek()) {
            ('/', Some('/')) => while chars.next_if(|&c| c != '\n').is_some() {},
            ('/', Some('*')) => {
                chars.next();
                let mut last = ' ';
                for c in chars.by_ref() {
                    if last == '*' && c == '/' {
                        break;
                    }
                    last = c;
                }
                out.push(' ');
            }
            (',', _) if !comma => comma = true,
            (c, _) if c.is_whitespace() => out.push(c),
            (c, _) => {
                if std::mem::take(&mut comma) && !matches!(c, ']' | '}') {
                    out.push(',');
                }
                out.push(c);
                if c == '"' {
                    while let Some(c) = chars.next() {
                        out.push(c);
                        if c == '\\' {
                            out.extend(chars.next());
                        } else if c == '"' {
                            break;
                        }
                    }
                }
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::to_json;
    use serde_json::{Value, json};

    fn parse(text: &str) -> Option<Value> {
        serde_json::from_str(&to_json(text)).ok()
    }

    #[test]
    fn comments_and_trailing_commas_disappear_and_strings_stay() {
        let text = "\u{feff}{ // one, }\n /* two \" , */ \"a\": \"x // , ] \\\" /* y */\",\n \"b\": [1, 2, /* c */ ],\n}";
        assert_eq!(
            parse(text),
            Some(json!({"a": "x // , ] \" /* y */", "b": [1, 2]}))
        );
    }

    #[test]
    fn broken_json_stays_broken() {
        for text in ["{\"a\": 1,, \"b\": 2}", "{\"a\" 1}", "[1 2]", "/* open"] {
            assert_eq!(parse(text), None, "{text}");
        }
    }
}
