//! Inline names keep their row's ink and line box during editing.
//! A one-line Input owns selection, the caret and horizontal scrolling.

use gpui::prelude::*;
use gpui::{Div, Entity, div, px};
use gpui_component::{
    Sizable as _, Size,
    input::{Input, InputState},
};

pub(crate) fn slot(size: f32) -> Div {
    let height = px((size * 1.4).round());
    div()
        .relative()
        .flex_1()
        .min_w(px(0.))
        .overflow_hidden()
        .h(height)
        .line_height(height)
        .text_size(px(size))
}

pub(crate) fn editor(input: &Entity<InputState>, size: f32) -> Input {
    // Input's custom Size is converted to text at 7/8 of that size.
    Input::new(input)
        .appearance(false)
        .bordered(false)
        .focus_bordered(false)
        .with_size(Size::Size(px(size / 0.875)))
        .w_full()
        .px_0()
        .py_0()
        .h_full()
        .line_height(px((size * 1.4).round()))
}
