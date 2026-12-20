//! Значения времени и выборка CSS-анимаций в вычисленный стиль.
//! Построение элементов и применение кадра к узлу принадлежат потребителям.

pub mod easing;
mod interpolation;
mod sampling;
pub mod transition;
pub mod transition_properties;

pub use interpolation::frame_at;
pub use sampling::sample_at;

/// `style` without its `transform`/`rotate`/`scale` (`transform`) and its
/// `opacity` (`opacity`), keeping what they make of the box: a containing
/// block and a stacking context (css-transforms-1 §2, css-color-4
/// §transparency), as `will-change` names them. A composited effect applies
/// the values to the box painted once instead.
pub fn without_composited(
    style: &mut crate::style::computed::Computed,
    transform: bool,
    opacity: bool,
) {
    use crate::style::computed::wc;
    if transform {
        style.reset_transforms.transform = None;
        style.reset_transforms.rotate_prop = None;
        style.reset_transforms.scale_prop = None;
        style.reset_effects.will_change |= wc::CB_ABS | wc::CB_FIXED | wc::STACK;
    }
    if opacity {
        style.reset_effects.opacity = None;
        style.reset_effects.will_change |= wc::STACK;
    }
}

/// The part of a keyframe `frame` a composite applies: its `transform`,
/// `rotate`, `scale` and `opacity`, nothing else.
pub fn composited_part(
    frame: &crate::style::computed::Computed,
) -> crate::style::computed::Computed {
    let mut part = crate::style::computed::Computed::default();
    part.reset_transforms.transform = frame.reset_transforms.transform;
    part.reset_transforms.rotate_prop = frame.reset_transforms.rotate_prop;
    part.reset_transforms.scale_prop = frame.reset_transforms.scale_prop;
    part.reset_effects.opacity = frame.reset_effects.opacity;
    part
}
