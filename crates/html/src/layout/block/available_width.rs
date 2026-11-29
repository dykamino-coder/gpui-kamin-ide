//! Определённая ширина содержимого блока, передаваемая вниз по потоку (`BoxConstraints::avail_w`).
//! Вход: стиль блока и ширина внешнего содержащего блока; выход — ширина содержимого в точках
//! или `None`, когда она зависит от раскладки (флоат, абсолют, колонки, вертикальное письмо).
//! По CSS 2 §10.2–10.4 доли ширины, полей и отступов разрешаются от содержащего блока, а
//! `min-width`/`max-width` ограничивают каждую пробную ширину, включая заполнение `auto`.

use crate::layout::block::sizing::BoxDimensions;
use crate::style::computed::{Computed, Display};
use crate::style::values::value::Len;

pub(crate) fn inner(st: &Computed, outer: Option<f32>) -> Option<f32> {
    inner_with_dimensions(st, &BoxDimensions::from_computed(st), outer)
}

pub(crate) fn inner_with_dimensions(
    st: &Computed,
    sizes: &BoxDimensions,
    outer: Option<f32>,
) -> Option<f32> {
    match st.reset_box_layout.display {
        Some(Display::Contents) => return outer,
        None | Some(Display::Block) | Some(Display::ListItem) => {}
        _ => return None,
    }
    containing_with_dimensions(st, sizes, outer)
}

/// A flex/grid container has a definite content width even when its auto
/// items need layout. Keep that percentage basis separate from stretch-fit.
pub(crate) fn containing_with_dimensions(
    st: &Computed,
    sizes: &BoxDimensions,
    outer: Option<f32>,
) -> Option<f32> {
    // Доли полей и отступов — от ширины содержащего блока (CSS 2.1 §8.3,
    // §8.4), то есть от `outer`. Прежде доля роняла всю цепочку в `None`, и
    // у детей процентные отступы считались от случайной базы
    // (`padding-percentage-inherit-001`: 6 точек вместо 30).
    let side = |l: Option<Len>| match l {
        None | Some(Len::Auto) => Some(0.0),
        Some(Len::Px(v)) => Some(v),
        Some(Len::Pct(k)) => outer.map(|o| k * o),
        _ => None,
    };
    match st.reset_box_layout.display {
        // Коробки нет — дети живут в потоке родителя.
        Some(Display::Contents) => return outer,
        None | Some(Display::Block | Display::ListItem | Display::Flex | Display::Grid) => {}
        _ => return None,
    }
    if st.wm().vertical()
        || st.reset_fragmentation.column_count.is_some()
        || st.reset_fragmentation.column_width.is_some()
    {
        return None;
    }
    let b = st.borders();
    let pb = side(st.reset_box_layout.padding.left)?
        + side(st.reset_box_layout.padding.right)?
        + side(b.left)?
        + side(b.right)?;
    let bb = sizes.border_box;
    let w = match sizes.preferred[0] {
        Some(Len::Px(w)) => {
            if bb {
                w - pb
            } else {
                w
            }
        }
        Some(Len::Pct(fraction)) => {
            // A percentage is definite when its containing block is definite.
            // Preserve deferred layout for out-of-flow and intrinsic limits.
            if matches!(
                st.reset_positioned.position,
                Some(
                    crate::style::computed::Position::Absolute
                        | crate::style::computed::Position::Fixed
                )
            ) {
                return None;
            }
            let outer = outer?;
            let width = fraction * outer;
            if bb { width - pb } else { width }
        }
        None | Some(Len::Auto) => {
            if st.reset_context.floated_box
                || st.reset_box_layout.float.is_some_and(|f| f != 0)
                || matches!(
                    st.reset_positioned.position,
                    Some(crate::style::computed::Position::Absolute)
                        | Some(crate::style::computed::Position::Fixed)
                )
            {
                return None;
            }

            outer?
                - side(st.reset_box_layout.margin.left)?
                - side(st.reset_box_layout.margin.right)?
                - pb
        }
        _ => return None,
    };
    // CSS 2 section 10.4 applies these bounds to every tentative width,
    // including a pixel width or the fill width of an auto block.
    let bound = |length| match length {
        None | Some(Len::Auto) => Some(None),
        Some(Len::Px(value)) => Some(Some(value)),
        Some(Len::Pct(value)) => outer.map(|outer| Some(value * outer)),
        _ => None,
    };
    let content_bound = |value: f32| (value - if bb { pb } else { 0.0 }).max(0.0);
    let minimum = bound(sizes.minimum[0])?.map(content_bound).unwrap_or(0.0);
    let maximum = bound(sizes.maximum[0])?
        .map(content_bound)
        .unwrap_or(f32::INFINITY);
    let w = w.min(maximum).max(minimum);
    (w > 0.0).then_some(w)
}
