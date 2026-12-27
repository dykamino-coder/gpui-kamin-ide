//! Анимации и переходы: от разрешённого стиля к GPUI-элементам, меняющимся во времени.
//!
//! Кадры `@keyframes` разрешаются ещё при обходе DOM (`dom::walk`); здесь они
//! интерполируются (`frames`, `easing`), накладываются на узел
//! (`animation_frame`, `animation_live`) и оборачиваются в переход
//! (`transition`). `motion` — offset-трансформ по `offset-path`, отдельный
//! проход по собранному дереву.

mod animation_frame;
pub(super) mod animation_live;
pub(crate) use kamin_layout::animation::clock;
mod composited;
pub mod frames;
mod first_letter;
mod keyframe;
mod keyframe_time;
pub(crate) mod motion;
