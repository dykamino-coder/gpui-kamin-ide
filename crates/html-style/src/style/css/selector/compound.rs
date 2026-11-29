//! Разбор составного селектора (Selector::parse_compound): тип, классы, id, атрибуты, псевдоклассы
//! и псевдоэлементы.

use super::*;

impl Selector {
    pub fn parse_compound(raw: &str, cx: &SelectorCx) -> Option<Selector> {
        let s = raw.trim();
        let namespace = match cx.default_ns {
            Some(true) => TypeNamespace::Xhtml,
            Some(false) => TypeNamespace::Foreign,
            None => TypeNamespace::Any,
        };
        if s.is_empty() || s == "*" || s == "*|*" {
            return Some(Selector {
                arguments: vec![],
                tag: None,
                tag_namespace: TypeNamespace::Any,
                argument_namespace: namespace,
                id: None,
                classes: vec![],
                attrs: vec![],
                pseudo: None,
                also: vec![],
                ancestor: None,
                prev: None,
                universal: !s.is_empty(),
            });
        }
        let mut sel = Selector {
            arguments: vec![],
            tag: None,
            tag_namespace: TypeNamespace::Any,
            argument_namespace: namespace,
            id: None,
            classes: vec![],
            attrs: vec![],
            pseudo: None,
            also: vec![],
            ancestor: None,
            prev: None,
            universal: false,
        };
        // Разделитель ищется ВНЕ скобок: в `:not(:first-child)` двоеточие и
        // точка — часть записи псевдокласса, а не начало следующего куска.
        // Пока это не учитывалось, `:not(...)` разбирался на два бессмысленных
        // псевдокласса и правило не совпадало ни с чем.
        let delim = |s: &str| {
            let mut depth = 0i32;
            let mut escaped = false;
            s.char_indices()
                .find(|(_, ch)| {
                    if escaped {
                        escaped = false;
                        return false;
                    }
                    match ch {
                        '\\' => escaped = true,
                        '(' => depth += 1,
                        ')' => depth -= 1,
                        '.' | '#' | ':' | '[' if depth == 0 => return true,
                        _ => {}
                    }
                    false
                })
                .map_or(s.len(), |(i, _)| i)
        };
        // Разбираем слева направо: имя тега идёт первым, дальше .класс/#id/:псевдо.
        let mut rest = s;
        let head_end = delim(rest);
        if head_end > 0 {
            let raw_name = rest[..head_end].trim();
            let local = raw_name
                .rsplit_once('|')
                .map_or(raw_name, |(_, local)| local);
            if local != "*" && !selector_tokens::ident(local) {
                return None;
            }
            let name = unescape(raw_name);
            // Пространство имён нам чуждо: `*|div` — тот же div, `*|*` —
            // универсал (селекторы-4 §type-nmsp).
            // Пространство имён нам чуждо, но НЕОБЪЯВЛЕННЫЙ префикс делает
            // селектор недействительным (css-namespaces-3 §5: «A type selector
            // … containing a namespace prefix that has not been previously
            // declared is an invalid selector»), а с ним и весь список:
            // `.test1, y|div { red }` после неверного `@namespace y` не красит
            // (`at-media-003`, `at-supports-045`, `at-supports-namespace-001/002`).
            let name = match name.rsplit_once('|') {
                Some((ns, t)) => {
                    if !cx.ns_declared(ns) {
                        return None;
                    }
                    t.to_ascii_lowercase()
                }
                None if name == "*" => name,
                None => {
                    sel.tag_namespace = namespace;
                    name.to_ascii_lowercase()
                }
            };
            sel.universal = name == "*";
            if !name.is_empty() && name != "*" {
                sel.tag = Some(name);
            }
        }
        rest = &rest[head_end..];
        while !rest.is_empty() {
            let kind = rest.as_bytes()[0] as char;
            let double_colon = rest.starts_with("::");
            let body = &rest[if double_colon { 2 } else { 1 }..];
            let end = delim(body);
            let name = &body[..end];
            // CSS Pseudo §5 allows further pseudos after element-backed ones,
            // but never a class, id or attribute on a pseudo-element.
            if let Some(last) = sel
                .pseudo
                .iter()
                .chain(sel.also.iter().rev())
                .find(|p| is_pseudo_element(p))
                && (kind != ':' || !is_element_backed(last))
            {
                return None;
            }
            if kind == '[' {
                // Атрибутное условие тянется до закрывающей скобки, кавычки
                // внутри — со своим содержимым.
                let mut end = 0usize;
                let mut quote: Option<char> = None;
                for (i, ch) in body.char_indices() {
                    match (quote, ch) {
                        (Some(q), c) if c == q => quote = None,
                        (Some(_), _) => {}
                        (None, '"') | (None, '\'') => quote = Some(ch),
                        (None, ']') => {
                            end = i;
                            break;
                        }
                        _ => {}
                    }
                }
                if end == 0 && !body.starts_with(']') {
                    return None;
                }
                let mut attr = selector_tokens::attr(&body[..end])?;
                if let Some(prefix) = attr.namespace.take() {
                    attr.namespace = match prefix.as_str() {
                        "" => None,
                        "*" => Some(prefix),
                        _ => {
                            if !cx.ns_declared(&prefix) {
                                return None;
                            }
                            Some(
                                cx.prefixes
                                    .as_ref()
                                    .and_then(|p| p.get(&prefix))
                                    .cloned()
                                    .unwrap_or(prefix),
                            )
                        }
                    };
                }
                sel.attrs.push(attr);
                rest = &body[end + 1..];
                continue;
            }
            if matches!(kind, '.' | '#') && !selector_tokens::ident(name) {
                return None;
            }
            match kind {
                '.' => sel.classes.push(unescape(name)),
                '#' => sel.id = Some(unescape(name)),
                ':' => {
                    // Неизвестный псевдокласс или псевдоэлемент делает
                    // селектор недействительным, а с ним и ВЕСЬ список
                    // (Selectors §3.1): `p:invalidPseudoClass, p.test1`
                    // не красит ни того, ни другого. Прежде неизвестное имя
                    // просто не совпадало, и вторая часть списка работала.
                    // Имя псевдокласса сравнивается без учёта регистра
                    // (`:FiRSt-cHIlD` — тот же `:first-child`).
                    let bare = name.to_ascii_lowercase();
                    if !known_pseudo(&bare) {
                        return None;
                    }
                    let head = bare.split('(').next().unwrap_or("");
                    // Only the four CSS2 pseudo-elements have a single-colon alias.
                    if is_pseudo_element(&bare)
                        && !double_colon
                        && !matches!(head, "before" | "after" | "first-line" | "first-letter")
                        || double_colon && !is_pseudo_element(&bare)
                    {
                        return None;
                    }
                    if bare.split('(').next() == Some("lang") {
                        let args = bare.strip_prefix("lang(")?.strip_suffix(')')?;
                        if split_top_level(args, ',')
                            .iter()
                            .any(|arg| selector_tokens::value(arg.trim()).is_none())
                        {
                            return None;
                        }
                    }
                    if let Some(prev) = sel.pseudo.take() {
                        sel.also.push(prev);
                    }
                    sel.pseudo = Some(pseudo_name(name))
                }
                _ => return None,
            }
            rest = &body[end..];
        }
        sel.prepare_arguments(cx);
        Some(sel)
    }
}

/// Имя псевдокласса в нижнем регистре. У `:is()`/`:where()` аргумент —
/// список селекторов, и его регистр (имена классов) сохраняется как есть.
fn pseudo_name(raw: &str) -> String {
    if let Some((head, arg)) = raw.split_once('(') {
        let head = head.to_ascii_lowercase();
        if matches!(
            head.as_str(),
            "is" | "where"
                | "matches"
                | "any"
                | "host"
                | "host-context"
                | "slotted"
                | "has"
                | "not"
                | "nth-child"
                | "nth-last-child"
                | "nth-of-type"
                | "nth-last-of-type"
        ) {
            return format!("{head}({arg}");
        }
    }
    unescape(raw).to_ascii_lowercase()
}
