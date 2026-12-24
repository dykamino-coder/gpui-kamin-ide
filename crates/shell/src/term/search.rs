//! Поиск по выводу терминала вместе с историей. Текущее совпадение — это
//! выделение: сетка сама двигает его вместе со строками, и его можно скопировать.

use alacritty_terminal::event::EventListener;
use alacritty_terminal::grid::{Dimensions, Scroll};
use alacritty_terminal::index::{Boundary, Column, Direction, Line, Point, Side};
use alacritty_terminal::selection::{Selection, SelectionType};
use alacritty_terminal::term::Term;
use alacritty_terminal::term::search::{Match, RegexIter, RegexSearch};

/// Перенесённая строка выше экрана, с которой ещё ищется начало совпадения.
const WRAPPED_ABOVE: i32 = 50;

/// Верх сетки, который закрывает панель поиска.
const UNDER_BAR: i32 = 2;

#[derive(Default)]
pub struct Find {
    pub query: String,
    /// Различать регистр.
    pub case: bool,
    regex: Option<RegexSearch>,
    /// Номер текущего совпадения с единицы, сверху вниз; 0 — ни на одном.
    pub place: usize,
    pub total: usize,
}

/// Ячейки совпадения на экране: строка и `начало..конец`.
pub type Found = (usize, usize, usize);

impl Find {
    pub fn set(&mut self, query: &str, case: bool) {
        let flags = if case { "(?-i)" } else { "(?i)" };
        // Слишком длинный запрос не собирается: находить по нему нечего.
        self.regex = (!query.is_empty())
            .then(|| RegexSearch::new(&format!("{flags}{}", regex::escape(query))).ok())
            .flatten();
        self.query = query.to_string();
        self.case = case;
    }

    /// К соседнему совпадению: `up` — выше по выводу. С края — на другой край.
    pub fn step<T: EventListener>(&mut self, term: &mut Term<T>, up: bool) {
        let Some(regex) = self.regex.as_mut() else {
            return self.recount(term);
        };
        let current = term.selection.as_ref().and_then(|s| s.to_range(term));
        let top = Line(-(term.grid().display_offset() as i32));
        let found = if up {
            let bottom = Point::new(top + term.screen_lines() - 1, term.last_column());
            let from = current.map_or(bottom, |r| r.start.sub(term, Boundary::None, 1));
            term.search_next(regex, from, Direction::Left, Side::Right, None)
        } else {
            let first = Point::new(top, Column(0));
            let from = current.map_or(first, |r| r.end.add(term, Boundary::None, 1));
            term.search_next(regex, from, Direction::Right, Side::Left, None)
        };
        if let Some(found) = found {
            let mut selection = Selection::new(SelectionType::Simple, *found.start(), Side::Left);
            selection.update(*found.end(), Side::Right);
            show(term, found.start().line);
            term.selection = Some(selection);
        }
        self.recount(term);
    }

    /// Сколько совпадений всего и на каком стоим.
    pub fn recount<T: EventListener>(&mut self, term: &Term<T>) {
        (self.place, self.total) = (0, 0);
        let current = term.selection.as_ref().and_then(|s| s.to_range(term));
        let top = Point::new(term.topmost_line(), Column(0));
        for found in self.matches(term, top, term.bottommost_line()) {
            self.total += 1;
            if current.is_some_and(|r| r.start == *found.start() && r.end == *found.end()) {
                self.place = self.total;
            }
        }
    }

    /// Совпадения на экране.
    pub fn visible<T: EventListener>(&mut self, term: &Term<T>) -> Vec<Found> {
        let top = -(term.grid().display_offset() as i32);
        let bottom = top + term.screen_lines() as i32 - 1;
        let above = Line((top - WRAPPED_ABOVE).max(term.topmost_line().0));
        let start = term.line_search_left(Point::new(Line(top), Column(0)));
        let start = start.max(Point::new(above, Column(0)));
        let mut cells = Vec::new();
        for found in self.matches(term, start, Line(bottom)) {
            let (from, to) = (*found.start(), *found.end());
            for line in from.line.0.max(top)..=to.line.0.min(bottom) {
                let left = if line == from.line.0 {
                    from.column.0
                } else {
                    0
                };
                let right = if line == to.line.0 {
                    to.column.0 + 1
                } else {
                    term.columns()
                };
                cells.push(((line - top) as usize, left, right));
            }
        }
        cells
    }

    fn matches<T>(&mut self, term: &Term<T>, start: Point, last: Line) -> Vec<Match> {
        let end = Point::new(last, term.last_column());
        self.regex.as_mut().map_or_else(Vec::new, |regex| {
            RegexIter::new(start, end, Direction::Right, term, regex).collect()
        })
    }
}

/// Строка, которой не видно, встаёт в середину экрана: видно, что вокруг.
fn show<T: EventListener>(term: &mut Term<T>, line: Line) {
    let (offset, rows) = (
        term.grid().display_offset() as i32,
        term.screen_lines() as i32,
    );
    if !(UNDER_BAR..rows).contains(&(line.0 + offset)) {
        term.scroll_display(Scroll::Delta(rows / 2 - line.0 - offset));
    }
}

#[cfg(test)]
#[path = "search_tests.rs"]
mod tests;
