//! The questions of the program: one with a text to confirm, one with a field to
//! fill in. Escape and a click beside it take it back.

pub mod workspace;

use crate::colors::rgba;
use crate::ui::dialog_controls::body_text;
pub use crate::ui::modal_model::{Modal, ModalAction};
use crate::ui::popover::button::{Kind, button};
use crate::ui::popover::place::{Place, Width};
use crate::ui::popover::sheet::Sheet;
use gpui::prelude::*;
use gpui::{AnyElement, App, Entity, SharedString, Window, div, px, relative};
use gpui_component::Sizable as _;
use gpui_component::input::{Input, InputState};
use kamin_metrics as m;
use kamin_theme::Palette;
use std::rc::Rc;

/// The field of a question.
pub(crate) struct Field<'a> {
    /// Made by the caller: its state needs the window it is shown in.
    pub(crate) input: &'a Entity<InputState>,
    pub(crate) focused: bool,
    /// Why what is typed will not do.
    pub(crate) error: Option<SharedString>,
}

pub(crate) fn render_modal(
    modal: &Modal,
    field: Option<Field>,
    p: &'static Palette,
    // The runs of the text are built from it: a style cannot change the family.
    base_font: gpui::Font,
    on_cancel: impl Fn(&mut Window, &mut App) + 'static,
    on_confirm: impl Fn(&mut Window, &mut App) + 'static,
) -> AnyElement {
    let g = &p.glass;
    // An extension waits for a real answer: a click beside it is none.
    let explicit_answer = matches!(modal.action, ModalAction::WorkspaceEdit(..));
    let (on_cancel, on_confirm) = (Rc::new(on_cancel), Rc::new(on_confirm));
    let beside = on_cancel.clone();
    let invalid = field.as_ref().is_some_and(|field| field.error.is_some());
    let width = if field.is_some() {
        Width::Between(380.0, 520.0)
    } else {
        Width::Between(340.0, 460.0)
    };
    let title = div()
        .flex_shrink_0()
        .text_size(px(m::FS_TITLE))
        .font_weight(gpui::FontWeight(560.0))
        .letter_spacing(px(m::FS_TITLE * -0.01))
        .text_color(rgba(g.ink))
        .child(modal.title.clone());
    let content = match field {
        Some(field) => entry(field, p, on_confirm.clone()),
        None => text(modal, p, base_font),
    };
    let cancel = (modal.cancel_label.clone()).unwrap_or_else(|| SharedString::from("Cancel"));
    let kind = if modal.danger { Kind::Red } else { Kind::Main };
    let answers = div()
        .flex_shrink_0()
        .flex()
        .justify_end()
        .gap(px(8.0))
        .child(button(
            "modal-cancel",
            cancel,
            Kind::Quiet,
            false,
            p,
            move |w, cx| on_cancel(w, cx),
        ))
        .child(button(
            "modal-confirm",
            modal.confirm_label.clone(),
            kind,
            invalid,
            p,
            move |w, cx| on_confirm(w, cx),
        ));
    let sheet = Sheet::new("modal-dialog", Place::Centre, width, p)
        .veil(crate::ui::scrim::veil())
        .child(
            div()
                .min_h(px(0.))
                .flex()
                .flex_col()
                .gap(px(10.0))
                .p(px(20.0))
                .child(title)
                .child(content)
                .child(answers.pt(px(8.0))),
        );
    frame("modal-scrim", sheet, !explicit_answer, move |w, cx| {
        beside(w, cx)
    })
}

/// Native questions and extension pages follow the same outside-click policy.
pub(super) fn frame(
    id: &'static str,
    sheet: Sheet,
    dismissible: bool,
    beside: impl Fn(&mut Window, &mut App) + 'static,
) -> AnyElement {
    // Both ends of the click are beside the dialog: a press that slides into it
    // or out of it closes nothing.
    div()
        .id(id)
        .absolute()
        .inset_0()
        .when(dismissible, |scrim| {
            scrim.on_click(move |_, window, cx| beside(window, cx))
        })
        .child(sheet)
        .into_any_element()
}

fn text(modal: &Modal, p: &Palette, base_font: gpui::Font) -> AnyElement {
    let text = match &modal.action {
        ModalAction::WorkspaceEdit(ticket, question) => div()
            .child(modal.body.clone())
            .child(question.render(*ticket, p))
            .into_any_element(),
        ModalAction::TerminalPaste(..) => div()
            .flex()
            .flex_col()
            .gap(px(8.))
            .child("New lines can run commands immediately. Review the text before pasting.")
            .child(
                div()
                    .id("terminal-paste-preview")
                    .font_family(crate::ui::term_canvas::FONT)
                    .text_size(px(m::FS_XS))
                    .text_color(rgba(p.glass.ink))
                    .bg(rgba(p.glass.field))
                    .rounded(px(10.0))
                    .px(px(12.0))
                    .py(px(9.0))
                    .max_h(px(176.))
                    .overflow_y_scroll()
                    .child(modal.body.clone()),
            )
            .into_any_element(),
        _ => body_text(&modal.body, p, base_font),
    };
    div()
        .id("modal-text")
        .min_h(px(0.))
        .overflow_y_scroll()
        .text_size(px(m::FS_LINE))
        .line_height(relative(1.5))
        .text_color(rgba(p.glass.ink_2))
        .child(text)
        .into_any_element()
}

/// Enter in the field confirms.
fn entry(
    field: Field,
    p: &Palette,
    confirm: Rc<impl Fn(&mut Window, &mut App) + 'static>,
) -> AnyElement {
    let line = match (&field.error, field.focused) {
        (Some(_), _) => p.accent_red,
        (None, true) => p.accent_primary,
        _ => p.ring,
    };
    let error = field.error.map(|error| {
        div()
            .text_size(px(m::FS_XS))
            .text_color(rgba(p.accent_red))
            .child(error)
    });
    let input = div()
        .h(px(38.0))
        .px(px(12.0))
        .flex()
        .items_center()
        .rounded(px(m::RADIUS_ITEM))
        .bg(rgba(p.glass.field))
        .border_1()
        .border_color(rgba(line))
        .text_color(rgba(p.glass.ink))
        .on_key_down(move |ev: &gpui::KeyDownEvent, window, cx| {
            if ev.keystroke.key.as_str() == "enter" {
                cx.stop_propagation();
                confirm(window, cx);
            }
        })
        .child(
            Input::new(field.input)
                .appearance(false)
                .with_size(gpui_component::Size::Size(px(m::FS_MD / 0.875)))
                .px_0()
                .py_0(),
        );
    div()
        .flex_shrink_0()
        .flex()
        .flex_col()
        .gap(px(6.0))
        .child(input)
        .children(error)
        .into_any_element()
}
