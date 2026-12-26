//! Сетка терминала: холст, курсор, мышь и ввод текста.

use crate::colors::{rgba, tint};
use crate::root::{RootView, TERM_CELL_H, TERM_CELL_W};
use crate::term::colors::Ink;
use crate::term::screen::Cursor;
use crate::ui::term_canvas::term_canvas;
use alacritty_terminal::vte::ansi::CursorShape;
use gpui::prelude::*;
use gpui::{Bounds, Context, MouseButton, Rgba, SharedString, div, px};
use kamin_theme::Palette;

fn ink(p: &Palette) -> Ink {
    let pack = |c| {
        let c: Rgba = rgba(c);
        u32::from(c) | 0xff
    };
    Ink {
        fg: pack(p.editor_fg),
        bg: pack(p.editor_bg),
        cursor: pack(p.editor_cursor),
    }
}

/// Готовая сетка активного терминала.
pub(crate) fn term_grid(
    root: &RootView,
    t: &crate::term::TermSession,
    found: Vec<crate::term::search::Found>,
    p: &Palette,
    cx: &mut Context<RootView>,
) -> gpui::Stateful<gpui::Div> {
    let mut screen = t.screen(&ink(p));
    for (row, from, to) in found {
        if let Some(row) = std::rc::Rc::make_mut(&mut screen).rows.get_mut(row) {
            row.found.push((from, to));
        }
    }
    let cursor = screen.cursor.clone().filter(|_| t.exit.is_none());
    let place = cursor.as_ref().map(|c| (c.col, c.row));
    let (view, focus) = (cx.entity(), root.terminal_focus.clone());
    let grid = term_canvas(
        screen,
        tint(rgba(p.accent_primary), 0.3).into(),
        tint(rgba(p.accent_orange), 0.35).into(),
        move |bounds, window, cx| {
            // Мышь слушается по всему окну: выделение тянут и за край сетки.
            let root = view.clone();
            window.on_mouse_event(move |ev: &gpui::MouseMoveEvent, phase, _, cx| {
                if phase.bubble() {
                    root.update(cx, |this, cx| this.term_mouse_move(ev, bounds, cx));
                }
            });
            let root = view.clone();
            window.on_mouse_event(move |ev: &gpui::MouseUpEvent, phase, _, cx| {
                if phase.bubble() {
                    root.update(cx, |this, cx| this.term_mouse_up(ev, bounds, cx));
                }
            });
            let (col, row) = place.unwrap_or_default();
            let at = gpui::point(px(col as f32 * TERM_CELL_W), px(row as f32 * TERM_CELL_H));
            let cell = gpui::size(px(TERM_CELL_W), px(TERM_CELL_H));
            let input = crate::state::term_text_input::TermTextInput {
                root: view,
                cursor: Bounds::new(bounds.origin + at, cell),
            };
            window.handle_input(&focus, input, cx);
        },
    );
    div()
        .id("terminal-grid")
        .relative()
        .flex_1()
        .min_h(px(0.))
        .overflow_hidden()
        .child(crate::probe::registry::probe_area("terminal"))
        .on_scroll_wheel(cx.listener(|this, ev: &gpui::ScrollWheelEvent, _, cx| {
            this.term_wheel(ev, cx);
        }))
        .on_mouse_down(MouseButton::Left, cx.listener(RootView::term_mouse_down))
        .on_mouse_down(MouseButton::Middle, cx.listener(RootView::term_mouse_down))
        .on_mouse_down(MouseButton::Right, cx.listener(RootView::term_mouse_down))
        .child(grid)
        .when_some(cursor, |el, c| el.child(cursor_el(root, c, p)))
}

/// Курсор — отдельный элемент поверх холста: его мигание перерисовывает одну
/// ячейку, а не экран.
fn cursor_el(root: &RootView, c: Cursor, p: &Palette) -> gpui::Div {
    let (bg, fg) = (rgba(p.editor_cursor), rgba(p.editor_bg));
    let width = c.cells as f32 * TERM_CELL_W;
    let place = div()
        .absolute()
        .left(px(c.col as f32 * TERM_CELL_W))
        .top(px(c.row as f32 * TERM_CELL_H))
        .w(px(width))
        .h(px(TERM_CELL_H));
    // Набираемое в IME показывается на месте курсора, пока не принято.
    if !root.term.marked.is_empty() {
        return place.w_auto().child(
            div()
                .bg(fg)
                .text_color(rgba(p.editor_fg))
                .border_b_1()
                .border_color(bg)
                .whitespace_nowrap()
                .child(SharedString::from(root.term.marked.clone())),
        );
    }
    // Ввод идёт не сюда — рамка вместо залитого блока, без мигания.
    if !root.term.focused {
        return place.border_1().border_color(bg);
    }
    let shape = c.shape;
    let draw = move |text: String| match shape {
        CursorShape::Beam => div().h_full().w(px(1.5)).bg(bg),
        CursorShape::Underline => div()
            .absolute()
            .bottom_0()
            .left_0()
            .w_full()
            .h(px(2.0))
            .bg(bg),
        CursorShape::HollowBlock => div().size_full().border_1().border_color(bg),
        _ => div().size_full().bg(bg).text_color(fg).child(text),
    };
    // Под RDP вечное мигание = постоянные кадры в сеть — курсор статичен.
    // Иначе 1.2 с по общему такту `anim_tick`: кадр только на смену видимости.
    if !c.blinking || crate::win_integration::reduce_motion() {
        return place.child(draw(c.text));
    }
    let typed_at = root.term.typed_at;
    let typing = move || typed_at.is_some_and(|at| at.elapsed().as_millis() < 500);
    place.child(
        crate::ui::ticking::ticking("term-cursor", 600, move |n| {
            crate::web::diag_why::tick("animation/term-cursor");
            draw(c.text.clone())
                .when(n % 2 == 1 && !typing(), |c| c.invisible())
                .into_any_element()
        })
        .size_full(),
    )
}
