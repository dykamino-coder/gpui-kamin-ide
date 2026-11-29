//! Pseudo-classes and pseudo-elements: known names, the parts of
//! :nth-*(… of S), splitting a selector list.

use super::*;

/// Известно ли имя псевдокласса или псевдоэлемента.
///
/// Перечень закрытый: по Selectors §3.1 неизвестное имя роняет весь список
/// селекторов, поэтому сюда входит и то, что мы разбираем, но не исполняем —
/// иначе правило с ним пропало бы целиком.
pub(super) fn known_pseudo(name: &str) -> bool {
    let head = name.split_once('(').map_or(name, |(h, _)| h);
    match head {
        // CSS Forms §3.1: the picker name is a nonempty list of control identifiers.
        "picker" => {
            return name
                .strip_prefix("picker(")
                .and_then(|s| s.strip_suffix(')'))
                .is_some_and(|args| {
                    selector_tokens::ident_list(args).is_some_and(|args| {
                        !args.is_empty()
                            && args.iter().all(|arg| arg.eq_ignore_ascii_case("select"))
                    })
                });
        }
        "picker-icon" | "-webkit-slider-thumb" | "details-content" => return name == head,
        _ => {}
    }
    is_pseudo_element(head)
        || matches!(
            head,
            "hover"
                | "active"
                | "focus"
                | "focus-visible"
                | "focus-within"
                | "link"
                | "visited"
                | "any-link"
                | "target"
                | "target-within"
                | "target-current"
                | "root"
                | "empty"
                | "scope"
                | "checked"
                | "indeterminate"
                | "default"
                | "disabled"
                | "enabled"
                | "read-only"
                | "read-write"
                | "required"
                | "optional"
                | "valid"
                | "invalid"
                | "in-range"
                | "out-of-range"
                | "placeholder-shown"
                | "autofill"
                | "open"
                | "modal"
                | "fullscreen"
                | "picture-in-picture"
                | "defined"
                | "host"
                | "host-context"
                | "has-slotted"
                | "first-child"
                | "last-child"
                | "only-child"
                | "first-of-type"
                | "last-of-type"
                | "only-of-type"
                | "nth-child"
                | "nth-last-child"
                | "nth-of-type"
                | "nth-last-of-type"
                | "nth-col"
                | "nth-last-col"
                | "not"
                | "is"
                | "where"
                | "has"
                | "matches"
                | "any"
                | "lang"
                | "dir"
        )
}

/// Псевдоэлемент, включая функциональные формы.
/// Имя может нести аргумент (`scroll-button(block-end)`) — сравнивается голова.
pub(super) fn is_pseudo_element(name: &str) -> bool {
    let head = name.split_once('(').map_or(name, |(h, _)| h);
    matches!(
        head,
        "before"
            | "slotted"
            | "after"
            | "first-line"
            | "first-letter"
            | "marker"
            | "placeholder"
            | "selection"
            | "backdrop"
            | "file-selector-button"
            | "picker"
            | "picker-icon"
            | "-webkit-slider-thumb"
            | "-webkit-scrollbar"
            // css-overflow-5: коробки собирает `dom.rs::scroll_marker_pass`.
            | "scroll-marker"
            | "scroll-marker-group"
            | "scroll-button"
            // HTML §15.5.4: the `<details>` slot box, `dom::walk::details_content`.
            | "details-content"
    )
}

/// CSS Pseudo §5: element-backed pseudo-elements admit further pseudos.
pub(super) fn is_element_backed(name: &str) -> bool {
    matches!(name, "details-content" | "file-selector-button")
}

/// Список селекторов через запятую вне скобок - для `of S` и `:has()`.
pub fn split_selector_list(raw: &str) -> Vec<&str> {
    split_top_level(raw, ',')
}

/// Разбор аргумента `:nth-child(An+B of S)`: An+B-часть и список S.
///
/// `of` ищется вне скобок, регистронезависимо, с границей идентификатора с
/// обеих сторон (перед ним пробел, после — не буква-цифра-дефис: `of.foo`
/// годится). Нет `of` — не of-форма; битая или пустая часть S делает весь
/// псевдокласс несопоставимым (вернётся пустой список — звать не с чем).
pub fn nth_of_parts(arg: &str) -> Option<(String, Vec<Selector>)> {
    nth_of_parts_in(arg, &SelectorCx::default())
}

pub(super) fn nth_of_parts_in(arg: &str, cx: &SelectorCx) -> Option<(String, Vec<Selector>)> {
    let bytes = arg.as_bytes();
    let mut depth = 0i32;
    let mut i = 0usize;
    let mut split = None;
    while i < bytes.len() {
        match bytes[i] {
            b'\\' => {
                i += 2;
                continue;
            }
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth -= 1,
            c if depth == 0
                && c.eq_ignore_ascii_case(&b'o')
                && bytes
                    .get(i + 1)
                    .is_some_and(|f| f.eq_ignore_ascii_case(&b'f'))
                && i > 0
                && bytes[i - 1].is_ascii_whitespace()
                && bytes
                    .get(i + 2)
                    .is_none_or(|c| !c.is_ascii_alphanumeric() && *c != b'-') =>
            {
                split = Some(i);
                break;
            }
            _ => {}
        }
        i += 1;
    }
    let at = split?;
    let anb = arg[..at].trim().to_string();
    let mut list = vec![];
    for one in split_top_level(&arg[at + 2..], ',') {
        let Some(sel) = Selector::parse_in(one, cx) else {
            return Some((anb, vec![]));
        };
        list.push(sel);
    }
    Some((anb, list))
}
