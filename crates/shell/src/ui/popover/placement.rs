//! Единое размещение слоёв: выбор стороны, ограничение коробки и прокрутка.

use gpui::{InteractiveElement, Overflow, Styled, px};

#[derive(Clone, Copy, Debug)]
pub(crate) enum Side {
    Below,
    Above,
    Right,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Frame {
    pub origin: [f32; 2],
    pub size: [f32; 2],
}

pub(crate) fn axis(position: f32, extent: f32, viewport: f32, margin: f32) -> f32 {
    let margin = margin.min(viewport.max(0.0) / 2.0);
    position.min(viewport - extent - margin).max(margin)
}

pub(crate) fn place(anchor: [f32; 2], size: [f32; 2], viewport: [f32; 2], margin: f32) -> [f32; 2] {
    [
        axis(anchor[0], size[0], viewport[0], margin),
        axis(anchor[1], size[1], viewport[1], margin),
    ]
}

/// Выбираем сторону до ограничения размера; при двух тесных сторонах — большую.
pub(crate) fn fit(
    anchor: [f32; 4],
    desired: [f32; 2],
    viewport: [f32; 2],
    side: Side,
    gap: f32,
) -> Frame {
    let margin = [
        8.0_f32.min(viewport[0] / 2.0),
        8.0_f32.min(viewport[1] / 2.0),
    ];
    let horizontal = matches!(side, Side::Right);
    let primary = usize::from(!horizontal);
    let cross = 1 - primary;
    let leading = (anchor[primary] - gap - margin[primary]).max(0.0);
    let trailing =
        (viewport[primary] - margin[primary] - anchor[primary] - anchor[primary + 2] - gap)
            .max(0.0);
    let prefer_leading = matches!(side, Side::Above);
    let (preferred, opposite) = if prefer_leading {
        (leading, trailing)
    } else {
        (trailing, leading)
    };
    let flip =
        preferred < desired[primary] && (opposite >= desired[primary] || opposite > preferred);
    let leading_side = prefer_leading != flip;
    let available = if leading_side { leading } else { trailing };
    let mut size = std::array::from_fn(|i| {
        desired[i]
            .max(0.0)
            .min((viewport[i] - 2.0 * margin[i]).max(0.0))
    });
    // Узкое окно допускает перекрытие родителя каскадом, сохраняя читаемую ширину.
    if !horizontal {
        size[primary] = size[primary].min(available);
    }
    let mut origin = [0.0; 2];
    origin[primary] = if leading_side {
        anchor[primary] - gap - size[primary]
    } else {
        anchor[primary] + anchor[primary + 2] + gap
    };
    origin[cross] = anchor[cross] + anchor[cross + 2] / 2.0 - size[cross] / 2.0;
    origin = place(origin, size, viewport, 8.0);
    Frame { origin, size }
}

impl Frame {
    /// Можно передать начало родителя для меню внутри кнопки.
    pub(crate) fn apply<T: Styled + InteractiveElement>(
        self,
        mut element: T,
        parent: [f32; 2],
    ) -> T {
        element.style().overflow.x = Some(Overflow::Scroll);
        element.style().overflow.y = Some(Overflow::Scroll);
        element
            .debug_selector(|| "shell-popup".into())
            .absolute()
            .left(px(self.origin[0] - parent[0]))
            .top(px(self.origin[1] - parent[1]))
            .right(gpui::auto())
            .bottom(gpui::auto())
            .min_w(px(0.0))
            .min_h(px(0.0))
            .w(px(self.size[0]))
            .max_w(px(self.size[0]))
            .max_h(px(self.size[1]))
    }
}

#[cfg(test)]
#[path = "placement_tests.rs"]
mod tests;
