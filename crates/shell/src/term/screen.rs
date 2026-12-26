//! Снимок экрана терминала для отрисовки: строки, курсор, выделение.

use alacritty_terminal::event::EventListener;
use alacritty_terminal::index::{Column, Line, Point, Side};
use alacritty_terminal::term::Term;
use alacritty_terminal::term::cell::{Cell, Flags};
use alacritty_terminal::term::color::Colors;
use alacritty_terminal::vte::ansi::{Color, CursorShape, NamedColor};

use super::colors::{Ink, mix, readable};

/// Линия под текстом (SGR 4:1…4:5). Точки и штрихи рисуются сплошной.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Underline {
    Single,
    Double,
    Curl,
}

/// Вид куска строки. Инверсия, яркость и тусклость уже учтены в цветах.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Style {
    pub fg: u32,
    /// `None` — фон терминала, рисовать нечего.
    pub bg: Option<u32>,
    pub bold: bool,
    pub italic: bool,
    pub strike: bool,
    pub underline: Option<(Underline, u32)>,
}

/// Соседние ячейки одного вида.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Span {
    pub col: usize,
    pub cells: usize,
    pub text: String,
    pub style: Style,
    /// Знак стоит в своей ячейке отдельно: широкий, со знаками над буквой или
    /// из запасного шрифта, у которого своя ширина.
    pub alone: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Row {
    pub spans: Vec<Span>,
    /// Выделенные ячейки, `начало..конец`.
    pub selected: Option<(usize, usize)>,
    /// Совпадения поиска, `начало..конец`.
    pub found: Vec<(usize, usize)>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cursor {
    pub col: usize,
    pub row: usize,
    pub cells: usize,
    pub shape: CursorShape,
    pub blinking: bool,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Screen {
    pub rows: Vec<Row>,
    pub cursor: Option<Cursor>,
}

pub fn capture<T: EventListener>(term: &Term<T>, ink: &Ink) -> Screen {
    use alacritty_terminal::grid::Dimensions;
    let grid = term.grid();
    let offset = grid.display_offset() as i32;
    let selection = term.selection.as_ref().and_then(|s| s.to_range(term));
    let rows = (0..term.screen_lines() as i32)
        .map(|row| {
            let line = Line(row - offset);
            let cells = &grid[line][..];
            let mut marked = (0..cells.len()).filter(|col| {
                selection.is_some_and(|r| r.contains(Point::new(line, Column(*col))))
            });
            let selected = marked
                .next()
                .map(|first| (first, marked.next_back().unwrap_or(first) + 1));
            Row {
                spans: spans(cells, ink, term.colors()),
                selected,
                found: Vec::new(),
            }
        })
        .collect();
    let alacritty_terminal::term::RenderableCursor { shape, point: at } =
        term.renderable_content().cursor;
    let shown = shape != CursorShape::Hidden && at.line.0 + offset < term.screen_lines() as i32;
    let cursor = shown.then(|| {
        let cell = &grid[at];
        Cursor {
            col: at.column.0,
            row: (at.line.0 + offset) as usize,
            cells: width(cell),
            shape,
            blinking: term.cursor_style().blinking,
            text: glyph(cell).collect(),
        }
    });
    Screen { rows, cursor }
}

fn spans(cells: &[Cell], ink: &Ink, set: &Colors) -> Vec<Span> {
    let mut out: Vec<Span> = Vec::new();
    let default_bg = set[NamedColor::Background].is_none();
    let end = cells
        .iter()
        .rposition(|cell| {
            if default_bg
                && cell.c == ' '
                && cell.bg == Color::Named(NamedColor::Background)
                && cell.flags.is_empty()
                && cell.extra.is_none()
            {
                return false;
            }
            if cell
                .flags
                .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
            {
                return false;
            }
            if width(cell) > 1 || glyph(cell).any(|c| c != ' ') {
                return true;
            }
            let paint = style(cell, ink, set);
            paint.bg.is_some() || paint.underline.is_some() || paint.strike
        })
        .map_or(0, |i| i + 1);
    for (col, cell) in cells[..end].iter().enumerate() {
        if cell
            .flags
            .intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER)
        {
            continue;
        }
        let style = style(cell, ink, set);
        let cells = width(cell);
        let alone = cells > 1 || !glyph(cell).all(in_terminal_font);
        match out.last_mut() {
            Some(last)
                if !alone && !last.alone && last.style == style && last.col + last.cells == col =>
            {
                last.text.extend(glyph(cell));
                last.cells += cells;
            }
            _ => out.push(Span {
                col,
                cells,
                text: glyph(cell).collect(),
                style,
                alone,
            }),
        }
    }
    out
}

fn width(cell: &Cell) -> usize {
    1 + usize::from(cell.flags.contains(Flags::WIDE_CHAR))
}

fn glyph(cell: &Cell) -> impl Iterator<Item = char> + '_ {
    let c = if cell.flags.contains(Flags::HIDDEN) || cell.c.is_control() {
        ' '
    } else {
        cell.c
    };
    std::iter::once(c).chain(cell.zerowidth().into_iter().flatten().copied())
}

fn in_terminal_font(c: char) -> bool {
    matches!(c, ' '..='\u{2ff}' | '\u{370}'..='\u{482}' | '\u{48a}'..='\u{52f}' | '\u{2500}'..='\u{259f}')
}

/// Рамки, блоки и powerline-стрелки: части картинки, их цвет не подправляется.
fn is_drawing(c: char) -> bool {
    matches!(c, '\u{2500}'..='\u{259f}' | '\u{e0a0}'..='\u{e0d7}')
}

fn style(cell: &Cell, ink: &Ink, set: &Colors) -> Style {
    let flags = cell.flags;
    let bold = flags.contains(Flags::BOLD);
    let fg_color = match cell.fg {
        // Жирный базовый цвет — яркий, как в xterm и VS Code.
        Color::Named(n) if bold && (n as usize) < 8 => Color::Indexed(n as u8 + 8),
        Color::Indexed(i @ 0..=7) if bold => Color::Indexed(i + 8),
        c => c,
    };
    let mut fg = ink.resolve(fg_color, set);
    let mut bg = ink.resolve(cell.bg, set);
    let mut painted =
        cell.bg != Color::Named(NamedColor::Background) || set[NamedColor::Background].is_some();
    if flags.contains(Flags::INVERSE) {
        std::mem::swap(&mut fg, &mut bg);
        painted = true;
    }
    if !is_drawing(cell.c) {
        fg = readable(fg, bg);
    }
    if flags.contains(Flags::DIM) {
        fg = mix(fg, bg, 0.5);
    }
    let line = if flags.contains(Flags::DOUBLE_UNDERLINE) {
        Some(Underline::Double)
    } else if flags.contains(Flags::UNDERCURL) {
        Some(Underline::Curl)
    } else if flags.intersects(Flags::ALL_UNDERLINES) || cell.hyperlink().is_some() {
        Some(Underline::Single)
    } else {
        None
    };
    Style {
        fg,
        bg: painted.then_some(bg),
        bold,
        italic: flags.contains(Flags::ITALIC),
        strike: flags.contains(Flags::STRIKEOUT),
        underline: line.map(|l| {
            (
                l,
                cell.underline_color().map_or(fg, |c| ink.resolve(c, set)),
            )
        }),
    }
}

/// Ячейка и её половина под точкой, заданной в долях ячейки.
pub(crate) fn cell_at(x: f32, y: f32, cols: usize, rows: usize) -> (usize, usize, Side) {
    let col = x.max(0.0);
    let side = if col.fract() < 0.5 && (col as usize) < cols {
        Side::Left
    } else {
        Side::Right
    };
    (
        (col as usize).min(cols.saturating_sub(1)),
        (y.max(0.0) as usize).min(rows.saturating_sub(1)),
        side,
    )
}

#[cfg(test)]
#[path = "screen_tests.rs"]
mod tests;
