//! Синхронизация overlay-окна и зоны вебвью на кадр.

use crate::state::model::RootView;

impl RootView {
    pub(crate) fn frame_overlay(&mut self) {
        // Второго окна нет — синхронизировать и показывать нечего.
        // Оверлеи рисует слой главного окна (`state/overlay_stack.rs`).
    }
}
