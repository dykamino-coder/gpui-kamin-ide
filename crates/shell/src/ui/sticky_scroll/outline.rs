//! Заголовки по отступам. В кэше только индексы последних пяти предков
//! и диапазон пустых строк до первой содержательной строки экрана.

use gpui_component::input::TabSize;
use ropey::{LineType::LF, Rope, RopeSlice};

const MAX_STICKY: usize = 5;

#[derive(Default)]
pub(super) struct Outline {
    // (верх экрана, первая непустая строка, её отступ)
    anchor: Option<(usize, usize, usize)>,
    pub(super) rows: Vec<usize>,
}

fn indent(line: RopeSlice<'_>, tab: TabSize) -> Option<usize> {
    match line.as_str() {
        Some(s) => count_indent(s.chars(), tab),
        None => count_indent(line.chars(), tab),
    }
}

fn count_indent(mut chars: impl Iterator<Item = char>, tab: TabSize) -> Option<usize> {
    let mut width = 0;
    while let Some(c) = chars.next() {
        match c {
            ' ' => width += 1,
            '\t' => width = tab.next_stop(width),
            // Как str::trim: строка только из пробелов Unicode не является
            // заголовком. В отступ входят лишь начальные пробелы и табы.
            c if c.is_whitespace() => return chars.any(|c| !c.is_whitespace()).then_some(width),
            _ => return Some(width),
        }
    }
    None
}

impl Outline {
    /// true, если нужно перечитать текст заголовков из буфера.
    pub(super) fn update(&mut self, text: &Rope, first: usize, tab: TabSize) -> bool {
        let old = self.anchor;
        if old.is_some_and(|(start, end, _)| (start..=end).contains(&first)) {
            return false;
        }
        let (row, depth) = if first == 0 {
            (0, 0)
        } else if first >= text.len_lines(LF) {
            (usize::MAX, 0)
        } else {
            // При движении вверх через пустые строки прежний якорь уже известен.
            let (stop, fallback) = old
                .filter(|&(start, _, _)| first < start)
                .map_or((usize::MAX, (usize::MAX, 0)), |(start, end, depth)| {
                    (start, (end, depth))
                });
            text.lines_at(first, LF)
                .take(stop - first)
                .enumerate()
                .find_map(|(i, line)| indent(line, tab).map(|depth| (first + i, depth)))
                .unwrap_or(fallback)
        };
        self.anchor = Some((first, row, depth));
        if depth == 0 {
            let changed = !self.rows.is_empty();
            self.rows.clear();
            return changed;
        }

        // При прокрутке вверх до ближайшего родителя контекст на той же
        // глубине не меняется. Вниз проверяем только пересечённые строки.
        let reuse = old
            .filter(|&(_, _, prev)| prev == depth && self.rows.last().is_none_or(|&i| i < first));
        let mut current = depth;
        let mut next = [0; MAX_STICKY];
        let mut count = 0;
        for (i, line) in (0..first).rev().zip(text.lines_at(first, LF).reversed()) {
            if count == 0 && reuse.is_some_and(|(_, end, _)| i <= end) {
                return false;
            }
            if let Some(smaller) = indent(line, tab)
                && smaller < current
            {
                next[count] = i;
                count += 1;
                current = smaller;
                if current == 0 || count == MAX_STICKY {
                    break;
                }
            }
        }
        let next = &mut next[..count];
        next.reverse();
        if self.rows == next {
            return false;
        }
        self.rows.clear();
        self.rows.extend_from_slice(next);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reference(lines: &[&str], first: usize) -> Vec<usize> {
        let depth = |s: &&str| {
            (!s.trim().is_empty()).then(|| {
                s.chars()
                    .take_while(|c| matches!(c, ' ' | '\t'))
                    .map(|c| if c == '\t' { 4 } else { 1 })
                    .sum::<usize>()
            })
        };
        let Some(mut current) = lines.iter().skip(first).find_map(depth) else {
            return vec![];
        };
        let mut rows = vec![];
        for i in (0..first).rev() {
            if let Some(smaller) = depth(&lines[i])
                && smaller < current
            {
                current = smaller;
                rows.push(i);
                if rows.len() == MAX_STICKY {
                    break;
                }
            }
        }
        rows.reverse();
        rows
    }

    #[test]
    fn scroll_and_jumps_match_full_scan() {
        let mut src = "top\r\n\tline\r\n".to_string();
        for i in 0..400 {
            let pad = " ".repeat((i * 17 + i / 19) % 16);
            let line = ["\t", "text", "🌳", "\u{2003}", "", "б", "\t\ttext"][i % 7];
            src.push_str(&format!("{pad}{line}\r\n"));
        }
        src.push_str(&"    row\n".repeat(200));
        src.push_str(&"\n".repeat(60));
        src.push_str(&format!("    {}value\n", " ".repeat(2048)));
        src.push_str("\n   \n");
        let lines: Vec<_> = src.lines().collect();
        let rope = Rope::from_str(&src);
        let tab = TabSize {
            tab_size: 4,
            hard_tabs: true,
        };
        let mut outline = Outline::default();
        let n = lines.len() + 3;
        for i in (0..n)
            .chain((0..n).rev())
            .chain((0..n).map(|i| (i * 71) % n))
        {
            let before = outline.rows.clone();
            let changed = outline.update(&rope, i, tab);
            assert_eq!(outline.rows, reference(&lines, i), "row {i}");
            assert_eq!(changed, before != outline.rows);
        }
    }
}
