//! Синхронизация overlay-окна и зоны вебвью на кадр.

use crate::state::model::RootView;
use gpui::{Context, Window};

impl RootView {
    pub(crate) fn frame_overlay(&mut self, _window: &mut Window, _cx: &mut Context<Self>) {
        // Второго окна нет — синхронизировать и показывать нечего.
        // Оверлеи рисует слой главного окна (`state/overlay_stack.rs`).
    }
}
