//! Ссылки в выводе терминала.

use alacritty_terminal::event::EventListener;
use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Point};
use alacritty_terminal::term::Term;
use alacritty_terminal::term::cell::Flags;

/// Открываются только эти: вывод программы — чужой текст, запускать по нему
/// произвольный обработчик нельзя.
const SCHEMES: [&str; 3] = ["https://", "http://", "mailto:"];

/// Ссылка под точкой: OSC 8 либо адрес в тексте, в том числе перенесённый на
/// следующую строку экрана.
pub(super) fn at<T: EventListener>(term: &Term<T>, point: Point) -> Option<String> {
    let grid = term.grid();
    if let Some(link) = grid[point].hyperlink() {
        let uri = link.uri();
        return SCHEMES
            .iter()
            .any(|s| uri.starts_with(s))
            .then(|| uri.to_string());
    }
    let start = term.line_search_left(point);
    let end = term.line_search_right(point);
    let mut text = Vec::new();
    let mut at = 0;
    let mut line = start.line;
    while line <= end.line {
        for col in 0..term.columns() {
            let here = Point::new(line, Column(col));
            if here == point {
                at = text.len();
            }
            if !grid[here].flags.contains(Flags::WIDE_CHAR_SPACER) {
                text.push(grid[here].c);
            }
        }
        line += 1;
    }
    find(&text, at)
}

fn find(text: &[char], at: usize) -> Option<String> {
    let inside = |c: &char| !c.is_whitespace() && !c.is_control() && !"<>\"'`{}|\\^".contains(*c);
    let from = text[..at.min(text.len())]
        .iter()
        .rposition(|c| !inside(c))
        .map_or(0, |i| i + 1);
    let word: Vec<char> = text[from..]
        .iter()
        .take_while(|c| inside(c))
        .copied()
        .collect();
    let begin = (0..word.len()).find(|i| {
        let rest = &word[*i..];
        SCHEMES
            .iter()
            .any(|s| rest.len() > s.len() && s.chars().eq(rest[..s.len()].iter().copied()))
    })?;
    // Знаки препинания и чужая скобка в конце — это уже фраза вокруг адреса.
    let mut url = &word[begin..];
    while let Some(last) = url.last() {
        let open = url.iter().filter(|c| **c == '(').count();
        let close = url.iter().filter(|c| **c == ')').count();
        if ".,;:!?]".contains(*last) || (*last == ')' && close > open) {
            url = &url[..url.len() - 1];
        } else {
            break;
        }
    }
    (from + begin..from + begin + url.len())
        .contains(&at)
        .then(|| url.iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn under(text: &str, needle: &str) -> Option<String> {
        let at = text[..text.find(needle).unwrap()].chars().count();
        find(&text.chars().collect::<Vec<_>>(), at)
    }

    #[test]
    fn an_address_is_taken_without_the_phrase_around_it() {
        let text = "см. (https://a.example/x?y=1), далее";
        assert_eq!(
            under(text, "example").as_deref(),
            Some("https://a.example/x?y=1")
        );
        assert_eq!(under(text, "далее"), None);
        assert_eq!(under(text, "), "), None);
        let wiki = "https://e.org/wiki/A_(b)";
        assert_eq!(under(wiki, "wiki").as_deref(), Some(wiki));
    }

    #[test]
    fn other_schemes_do_not_open() {
        assert_eq!(under("file:///c:/x.exe", "x.exe"), None);
        assert_eq!(under("https://", "https"), None);
    }
}
