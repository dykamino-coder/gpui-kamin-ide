//! The two ways the panels stand right of the sidebar: as islands with the
//! picture between them, or joined into one sheet that only lines divide.

use std::sync::atomic::{AtomicBool, Ordering};

static JOINED: AtomicBool = AtomicBool::new(false);

pub fn set_islands(on: bool) {
    JOINED.store(!on, Ordering::Relaxed);
}

pub fn islands() -> bool {
    !JOINED.load(Ordering::Relaxed)
}

/// Between two panels: the picture behind the window is seen there.
pub fn gap() -> f32 {
    if islands() { 8.0 } else { 0.0 }
}

pub fn card_radius() -> f32 {
    if islands() { 15.0 } else { 0.0 }
}

/// What fills a panel ends inside its 1 px frame: with a smaller radius it
/// covers the frame's arc.
pub fn panel_body_radius() -> f32 {
    (card_radius() - 1.0).max(0.0)
}
