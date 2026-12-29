//! The two ways the panels stand right of the sidebar: as islands with the
//! picture between them, or joined into one sheet that only lines divide.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

static JOINED: AtomicBool = AtomicBool::new(false);

// The saved choice is available to controls immediately. Geometry always
// reads the same sample, including prepaint, pointer handling and overlays.
static PHASE: AtomicU32 = AtomicU32::new(1.0f32.to_bits());

pub fn separation() -> f32 {
    f32::from_bits(PHASE.load(Ordering::Relaxed))
}

pub fn set_separation(amount: f32) {
    PHASE.store(amount.clamp(0.0, 1.0).to_bits(), Ordering::Relaxed);
}

pub fn layout_moving() -> bool {
    separation() != f32::from(islands())
}

pub fn status_height() -> f32 {
    34.0 + 2.0 * separation()
}

pub fn set_islands(on: bool) {
    aim_islands(on);
    set_separation(f32::from(on));
}

pub fn aim_islands(on: bool) {
    JOINED.store(!on, Ordering::Relaxed);
}

pub fn islands() -> bool {
    !JOINED.load(Ordering::Relaxed)
}

/// Between two panels: the picture behind the window is seen there.
pub fn gap() -> f32 {
    8.0 * separation()
}

/// Between the chats of the Zen mode and around them. The strip over them starts
/// where they do.
pub const ZEN_GAP: f32 = 12.0;

/// Largest animated edge on one panel.
pub const ISLAND_RADIUS: f32 = 15.0;

pub fn card_radius() -> f32 {
    ISLAND_RADIUS * separation()
}

/// What fills a panel ends inside its 1 px frame: with a smaller radius it
/// covers the frame's arc.
pub fn panel_body_radius() -> f32 {
    (card_radius() - 1.0).max(0.0)
}
