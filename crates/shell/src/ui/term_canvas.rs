//! Холст терминала: сетка рисуется прямо в кадр, без элемента на каждый кусок
//! строки. Каждая ячейка стоит на своём месте сетки, какой бы ширины ни был
//! знак из запасного шрифта.

use gpui::prelude::*;
use gpui::{
    App, Bounds, Font, FontFeatures, FontStyle, FontWeight, Hsla, Pixels, Point, SharedString,
    StrikethroughStyle, TextRun, UnderlineStyle, Window, canvas, fill, point, px, size,
};

use crate::root::{TERM_CELL_H, TERM_CELL_W};
use crate::term::screen::{Row, Screen, Span, Style, Underline};

pub(crate) const FONT: &str = "JetBrains Mono";
pub(crate) const FONT_SIZE: f32 = 13.0;

/// Сетка экрана. `selection` и `found` — цвета выделения и совпадений поиска
/// поверх фона ячеек; `ready`
/// зовётся при отрисовке с границами сетки (мышь и ввод текста).
pub(crate) fn term_canvas(
    screen: std::rc::Rc<Screen>,
    selection: Hsla,
    found: Hsla,
    ready: impl FnOnce(Bounds<Pixels>, &mut Window, &mut App) + 'static,
) -> impl IntoElement {
    canvas(
        |_, _, _| (),
        move |bounds, _, window, cx| {
            for (i, row) in screen.rows.iter().enumerate() {
                paint_backgrounds(row, i, bounds.origin, [selection, found], window);
            }
            for (i, row) in screen.rows.iter().enumerate() {
                paint_text(row, i, bounds.origin, window, cx);
            }
            ready(bounds, window, cx);
        },
    )
    .absolute()
    .size_full()
}

/// Прямоугольник ячеек, выровненный по пикселям экрана: у соседних фонов
/// общая граница, без просвета.
fn cells(origin: Point<Pixels>, row: usize, from: usize, to: usize, scale: f32) -> Bounds<Pixels> {
    let snap = |v: f32| px((v * scale).round() / scale);
    let x = |col: usize| snap(f32::from(origin.x) + col as f32 * TERM_CELL_W);
    let y = |row: usize| snap(f32::from(origin.y) + row as f32 * TERM_CELL_H);
    Bounds::from_corners(point(x(from), y(row)), point(x(to), y(row + 1)))
}

fn paint_backgrounds(
    row: &Row,
    i: usize,
    origin: Point<Pixels>,
    [selection, found]: [Hsla; 2],
    window: &mut Window,
) {
    let scale = window.scale_factor();
    for span in &row.spans {
        if let Some(bg) = span.style.bg {
            let area = cells(origin, i, span.col, span.col + span.cells, scale);
            window.paint_quad(fill(area, gpui::rgba(bg)));
        }
    }
    for (from, to) in &row.found {
        window.paint_quad(fill(cells(origin, i, *from, *to, scale), found));
    }
    if let Some((from, to)) = row.selected {
        window.paint_quad(fill(cells(origin, i, from, to, scale), selection));
    }
}

fn paint_text(row: &Row, i: usize, origin: Point<Pixels>, window: &mut Window, cx: &mut App) {
    let mut rest = &row.spans[..];
    while let Some(first) = rest.first() {
        let count = joined(rest);
        let (line, tail) = rest.split_at(count);
        rest = tail;
        let text: String = line.iter().map(|s| s.text.as_str()).collect();
        if text.trim().is_empty() && line.iter().all(|s| plain(&s.style)) {
            continue;
        }
        let runs: Vec<TextRun> = line.iter().map(run).collect();
        let text = SharedString::from(text);
        let shape = |size: f32, cell: Option<Pixels>, window: &Window| {
            let text = text.clone();
            window.text_system().shape_line(text, px(size), &runs, cell)
        };
        let (shaped, inset) = if first.alone {
            // Знак из запасного шрифта: шире ячейки — уменьшается, уже —
            // стоит посередине.
            let room = first.cells as f32 * TERM_CELL_W;
            let natural = shape(FONT_SIZE, None, window);
            let width = f32::from(natural.width);
            if width > room + 0.5 {
                (shape(FONT_SIZE * room / width, None, window), 0.0)
            } else {
                (natural, (room - width) / 2.0)
            }
        } else {
            (shape(FONT_SIZE, Some(px(TERM_CELL_W)), window), 0.0)
        };
        let at = origin
            + point(
                px(first.col as f32 * TERM_CELL_W + inset),
                px(i as f32 * TERM_CELL_H),
            );
        let painted = shaped.paint(at, px(TERM_CELL_H), gpui::TextAlign::Left, None, window, cx);
        if let Err(error) = painted {
            eprintln!("[term] row {i} was not painted: {error}");
        }
        for span in line {
            if let Some((Underline::Double, color)) = span.style.underline {
                let y = px(i as f32 * TERM_CELL_H + TERM_CELL_H - 1.0);
                let start = origin + point(px(span.col as f32 * TERM_CELL_W), y);
                let size = size(px(span.cells as f32 * TERM_CELL_W), px(1.0));
                window.paint_quad(fill(Bounds::new(start, size), gpui::rgba(color)));
            }
        }
    }
}

/// Сколько первых кусков набираются одной строкой.
fn joined(spans: &[Span]) -> usize {
    if spans[0].alone {
        return 1;
    }
    1 + spans
        .windows(2)
        .take_while(|pair| !pair[1].alone && pair[0].col + pair[0].cells == pair[1].col)
        .count()
}

fn plain(style: &Style) -> bool {
    style.underline.is_none() && !style.strike
}

fn run(span: &Span) -> TextRun {
    let style = &span.style;
    TextRun {
        len: span.text.len(),
        font: Font {
            family: FONT.into(),
            features: FontFeatures::disable_ligatures(),
            fallbacks: None,
            weight: if style.bold {
                FontWeight::BOLD
            } else {
                FontWeight::NORMAL
            },
            style: if style.italic {
                FontStyle::Italic
            } else {
                FontStyle::Normal
            },
            stretch: gpui::FontStretch::Normal,
            variations: Default::default(),
        },
        color: gpui::rgba(style.fg).into(),
        background_color: None,
        font_size: None,
        background_pad: Default::default(),
        background_radius: Default::default(),
        background_line_gap: false,
        background_owner: 0,
        background_border: None,
        underline: style.underline.map(|(line, color)| UnderlineStyle {
            thickness: px(1.0),
            color: Some(gpui::rgba(color).into()),
            wavy: line == Underline::Curl,
        }),
        strikethrough: style.strike.then(|| StrikethroughStyle {
            thickness: px(1.0),
            color: Some(gpui::rgba(style.fg).into()),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn neighbouring_cells_share_a_pixel_edge() {
        let origin = point(px(14.3), px(8.7));
        for col in 0..40 {
            let left = cells(origin, 2, col, col + 1, 1.25);
            let right = cells(origin, 2, col + 1, col + 2, 1.25);
            assert_eq!(left.right(), right.left());
            let edge = f32::from(left.right()) * 1.25;
            assert!((edge - edge.round()).abs() < 0.01, "{edge}");
        }
    }

    #[test]
    fn only_adjacent_font_characters_are_shaped_together() {
        let style = Style {
            fg: 0,
            bg: None,
            bold: false,
            italic: false,
            strike: false,
            underline: None,
        };
        let span = |col, cells, alone| Span {
            col,
            cells,
            text: "x".repeat(cells),
            style,
            alone,
        };
        let row = [
            span(0, 2, false),
            span(2, 3, false),
            span(5, 2, true),
            span(7, 1, false),
        ];
        assert_eq!(joined(&row), 2);
        assert_eq!(joined(&row[2..]), 1);
        assert_eq!(joined(&row[3..]), 1);
    }
}
