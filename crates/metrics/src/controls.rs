//! Dimensions and timings exported to Bridge by scripts/ci/design-tokens.mjs.
//! The native springs use physical parameters, not fixed CSS durations.

pub const DISABLED_OPACITY: f32 = 0.5;
pub const BUTTON_SUBMIT_HEIGHT: f32 = 40.0;
pub const BUTTON_HEIGHT: f32 = 30.0;
pub const BUTTON_PADDING: f32 = 13.0;
pub const BUTTON_RADIUS: f32 = 9.0;
pub const CHAT_TILE: f32 = 24.0;
pub const CHAT_TILE_RADIUS: f32 = 7.0;
pub const CHAT_SWATCH: f32 = 20.0;
pub const SWITCH_WIDTH: f32 = 42.0;
pub const SWITCH_HEIGHT: f32 = 20.0;
pub const SWITCH_EDGE: f32 = 2.0;
pub const SWITCH_THUMB: f32 = 25.0;
pub const FAST_FRAME_MS: u64 = 10;
pub const SLOW_FRAME_MS: u64 = 33;
pub const MOTION_FADE: u64 = 100;
pub const MOTION_LOCATE: u64 = 900;
pub const TOAST_DISMISS_MS: u64 = 160;
pub const TOAST_LIFETIME_MS: u64 = 2100;
pub const MOTION_FAST: u64 = 140;
pub const MOTION_NORMAL: u64 = 180;
pub const MOTION_SLOW: u64 = 250;
pub const MOTION_SPIN: u64 = 1100;
pub const MOTION_PULSE: u64 = 1000;
pub const MOTION_URGENT: u64 = 800;
pub const MOTION_SHIMMER: u64 = 1400;
pub const MOTION_SWEEP: u64 = 1800;
pub const MOTION_GLIMMER: u64 = 2600;
pub const MOTION_STEP: u64 = 320;
pub const MOTION_REDUCED: f32 = 0.01;
pub const MOTION_PAGE: u64 = 190;
pub const MOTION_FOLD: u64 = 210;
pub const MOTION_SWAP: u64 = 340;
pub const EASE_ENTER: [f32; 4] = [0.22, 0.9, 0.3, 1.0];
pub const EASE_PRESS: [f32; 4] = [0.34, 1.32, 0.64, 1.0];
