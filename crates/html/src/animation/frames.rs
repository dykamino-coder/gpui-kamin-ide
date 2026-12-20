//! Keyframe animation applied to an element.
//! Выборка и интерполяция CSS-кадров принадлежат style::animation.

mod frozen;
pub(crate) use crate::style::animation::sample_at;
pub(crate) use frozen::bake_frozen;
