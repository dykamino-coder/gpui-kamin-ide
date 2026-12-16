//! Границы меню во viewport; выбор стороны остаётся у вызывающего кода.

pub(crate) fn axis(position: f32, extent: f32, viewport: f32, margin: f32) -> f32 {
    position.min(viewport - extent - margin).max(margin)
}

pub(crate) fn place(anchor: [f32; 2], size: [f32; 2], viewport: [f32; 2], margin: f32) -> [f32; 2] {
    [
        axis(anchor[0], size[0], viewport[0], margin),
        axis(anchor[1], size[1], viewport[1], margin),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn placement_keeps_fitting_coordinates_and_bounds_both_axes() {
        assert_eq!(
            place([30.0, 40.0], [100.0, 80.0], [800.0, 600.0], 8.0),
            [30.0, 40.0]
        );
        assert_eq!(
            place([-20.0, 590.0], [100.0, 80.0], [800.0, 600.0], 8.0),
            [8.0, 512.0]
        );
    }

    #[test]
    fn oversized_content_uses_the_leading_margin() {
        assert_eq!(
            place([180.0, 200.0], [240.0, 300.0], [200.0, 150.0], 8.0),
            [8.0, 8.0]
        );
    }
}
