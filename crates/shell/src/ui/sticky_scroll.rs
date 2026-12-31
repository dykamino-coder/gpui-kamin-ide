//! Sticky-scroll редактора (VS Code editor.stickyScroll): заголовки
//! объемлющих блоков липнут к верху вьюпорта. Модель — INDENTATION
//! (официальный фолбэк VS Code, работает для любого языка): предки первой
//! видимой строки = цепочка вышестоящих строк со строго меньшим отступом.
//! Скролл-оффсет — из vendored-патча gpui-component (pub scroll_handle).

use crate::events::EdEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::host_link::ShellEvent;

mod outline;

use gpui_component::input::{Rope, TabSize};

/// Строка заголовка пробелами вместо табуляций: её рисует обычный текст,
/// который позиций табуляции не знает.
fn spaced(line: String, tab: TabSize) -> String {
    if !line.contains('\t') {
        return line;
    }
    let (mut out, mut column) = (String::new(), 0);
    for c in line.chars() {
        if c == '\t' {
            let stop = tab.next_stop(column);
            out.extend(std::iter::repeat_n(' ', stop - column));
            column = stop;
        } else {
            out.push(c);
            column += if c >= '\u{3000}' { 2 } else { 1 };
        }
    }
    out
}

#[derive(Default)]
pub(crate) struct Cache {
    source: Option<((gpui::EntityId, u64), TabSize)>,
    outline: outline::Outline,
    rows: Vec<(usize, SharedString)>,
}

impl Cache {
    pub(crate) fn rows(
        &mut self,
        source: (gpui::EntityId, u64),
        tab: TabSize,
        text: &Rope,
        first: usize,
    ) -> &[(usize, SharedString)] {
        if self.source != Some((source, tab)) {
            self.source = Some((source, tab));
            self.outline = outline::Outline::default();
            self.rows.clear();
        }
        if self.outline.update(text, first, tab) {
            self.rows.clear();
            self.rows.extend(self.outline.rows.iter().map(|&index| {
                let mut title = text.line(index, ropey::LineType::LF).to_string();
                if title.ends_with('\n') {
                    title.pop();
                    if title.ends_with('\r') {
                        title.pop();
                    }
                }
                (index, SharedString::from(spaced(title, tab)))
            }));
        }
        &self.rows
    }
}

/// The height of a line of code.
pub const EDITOR_LINE_H: f32 = m::EDITOR_LINE_HEIGHT;

/// Рендер стопки: absolute top-0, фон редактора, нижняя граница; клик по
/// строке → GotoLine (как в VS Code — прыжок к заголовку).
pub fn sticky_overlay(
    rows: &[(usize, SharedString)],
    // How many lines the file has: the column of numbers grows with it
    total: usize,
    path: &str,
    p: &'static Palette,
    tx: &Sender<ShellEvent>,
) -> Option<AnyElement> {
    if rows.is_empty() {
        return None;
    }
    let digits = (total.max(1).ilog10() + 1).clamp(3, 7);
    let numbers = 12.6 + digits as f32 * m::EDITOR_FONT_SIZE * 0.6 + 18.0;
    let mut col = div()
        .absolute()
        .top(px(0.0))
        .left(px(0.0))
        .right(px(0.0))
        .flex()
        .flex_col()
        .child(crate::backdrop::panel_ground(p))
        .border_b_1()
        .border_color({
            let mut c = rgba(p.text_primary);
            c.a = 0.08;
            c
        })
        .shadow(crate::ui::shadows::mini());
    let path = SharedString::from(path.to_owned());
    for (idx, text) in rows {
        let line_1based = (idx + 1) as u32;
        let tx = tx.clone();
        let path = path.clone();
        let hover_bg = {
            let mut c = rgba(p.text_primary);
            c.a = 0.06;
            c
        };
        col = col.child(
            div()
                .id(SharedString::from(format!("sticky-{idx}")))
                .focus_ring(&format!("sticky-{idx}"), 4.0, rgba(p.accent_primary))
                .flex()
                .items_center()
                .h(px(EDITOR_LINE_H))
                .overflow_hidden()
                .whitespace_nowrap()
                .cursor_pointer()
                .hover(move |s| s.bg(hover_bg))
                .on_press(move |_, cx| {
                    cx.stop_propagation();
                    let _ = tx.try_send(ShellEvent::Ed(EdEvent::GotoLine(
                        path.to_string(),
                        line_1based,
                    )));
                })
                .child(
                    // Гуттер под номер строки — ширина как у редактора
                    div()
                        .flex_shrink_0()
                        .w(px(numbers))
                        .pr(px(18.0))
                        .text_color(rgba(p.text_muted))
                        .child(
                            div()
                                .flex()
                                .justify_end()
                                .child(SharedString::from(line_1based.to_string())),
                        ),
                )
                .child(
                    div()
                        .flex_1()
                        .min_w(px(0.))
                        .overflow_hidden()
                        .text_color(rgba(p.text_secondary))
                        .child(text.clone()),
                ),
        );
    }
    Some(col.into_any_element())
}

#[cfg(test)]
mod tests {
    use super::{Cache, TabSize};
    use ropey::Rope;

    const TAB: TabSize = TabSize {
        tab_size: 4,
        hard_tabs: true,
    };

    fn compute(text: &str, first: usize) -> Vec<usize> {
        Cache::default()
            .rows((1.into(), 0), TAB, &Rope::from_str(text), first)
            .iter()
            .map(|row| row.0)
            .collect()
    }

    #[test]
    fn same_scroll_position_refreshes_on_edit_reload_and_tab_switch() {
        let mut cache = Cache::default();
        for (id, revision, name) in [(1, 0, "first"), (1, 1, "changed"), (2, 1, "other")] {
            let text = Rope::from_str(&format!("{name}\r\n    inside\r\n"));
            let rows = cache.rows((id.into(), revision), TAB, &text, 1);
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].1.as_ref(), name);
        }
    }

    const SRC: &str = "fn outer() {\n    let a = 1;\n    if a > 0 {\n        for i in 0..3 {\n            println!(\"{i}\");\n            let b = i;\n            let c = b;\n            let d = c;\n        }\n    }\n}\n";

    #[test]
    fn tabs_count_to_their_stops() {
        // Два пробела и таб — та же глубина, что один таб.
        let text = Rope::from_str("\tif a\tthen\n  \tx\n\t\ty\n\t\tz\n");
        let mut cache = Cache::default();
        let source = (1.into(), 0);
        assert_eq!(cache.rows(source, TAB, &text, 1), []);
        let [(1, title)] = cache.rows(source, TAB, &text, 3) else {
            panic!("the nearest line less indented")
        };
        assert_eq!(title.as_ref(), "    x");
        assert_eq!(
            super::spaced("\tif a\tthen".into(), TAB),
            "    if a    then"
        );
        let eight = TabSize { tab_size: 8, ..TAB };
        assert_eq!(super::spaced("ab\tc".into(), eight), "ab      c");
    }

    #[test]
    fn ancestors_by_indent() {
        // Вьюпорт начинается с "let b = i;" (idx 5, indent 12):
        // предки = for (idx 3), if (idx 2), fn (idx 0)
        let s = compute(SRC, 5);
        assert_eq!(s, vec![0, 2, 3]);
    }

    #[test]
    fn top_of_file_no_sticky() {
        assert!(compute(SRC, 0).is_empty());
    }

    #[test]
    fn near_header_single_ancestor() {
        // first_visible=1 ("let a"): единственный предок fn(0)
        assert_eq!(compute(SRC, 1), vec![0]);
    }

    #[test]
    fn blank_lines_skipped() {
        let src = "fn f() {\n\n    x;\n\n    y;\n}\n";
        let s = compute(src, 4); // "    y;"
        assert_eq!(s, vec![0]);
    }
}
