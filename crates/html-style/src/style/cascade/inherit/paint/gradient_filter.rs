//! Наследование, окраска: цветовой `filter` элемента на фоновые изображения.
//! Filter Effects 1 §5: цветовые операции потребляют уже
//! отрисованное изображение, поэтому источник заворачивается в `filter(...)`
//! как источник `bg_image` с сохранением геометрии, а размытие остаётся на
//! группе поддерева.

use crate::style::computed::{Computed, Filter, ImageFilter, ImageSource};

/// URL operands need pixel filtering too: changing gradient stops cannot
/// recolor a decoded raster or SVG. Preserve each layer's CSS geometry.
pub(super) fn apply_urls(
    c: &mut crate::style::background_paint::BackgroundValues,
    f: Filter,
    operations: &[Filter],
) {
    if operations.iter().all(|op| op.color_matrix().is_none()) && f.color_matrix().is_none() {
        return;
    }
    for image in std::iter::once(&mut c.top.image)
        .chain(c.layers.iter_mut().flatten().map(|layer| &mut layer.image))
        .flatten()
    {
        if image.loads_url() {
            *image = ImageSource::Filter {
                image: Box::new(image.clone()),
                program: ImageFilter::color_filter(f, operations),
            };
        }
    }
}

pub(super) fn apply(
    c: &mut crate::style::background_paint::BackgroundValues,
    own: &Computed,
    f: Filter,
    operations: &[Filter],
) {
    if own.reset_background.gradient.is_none()
        || c.layers.is_some()
        || operations.iter().all(|op| op.color_matrix().is_none()) && f.color_matrix().is_none()
    {
        return;
    }
    let Some(image) = c.gradient_image.clone() else {
        return;
    };
    set!(
        c.top.image,
        Some(ImageSource::Filter {
            image: Box::new(image),
            program: ImageFilter::color_filter(f, operations),
        })
    );
    set!(c.gradient, None);
    set!(c.gradient_image, None);
}
