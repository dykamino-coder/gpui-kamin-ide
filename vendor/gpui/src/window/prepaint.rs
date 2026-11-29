//! Restoring window scopes for heap-backed descendant visits.

use crate::{Bounds, Pixels, Point, PrepaintContext, PrepaintScope, Style};

impl<'env> PrepaintContext<'env> {
    pub(crate) fn child_style<'a>(&self, style: &Style, bounds: Bounds<Pixels>) -> PrepaintScope<'a>
    where
        'env: 'a,
    {
        self.scope(
            |window, _| {
                let depth = (
                    window.text_style_stack.clone(),
                    window.content_mask_stack.len(),
                );
                if let Some(text) = style.text_style() {
                    window.push_text_style_ref(text);
                }
                let clip = window.push_content_mask(style.overflow_mask_snapped(bounds, window));
                (depth, clip)
            },
            |window, _, (depth, clip)| {
                window.text_style_stack = depth.0;
                window.content_mask_stack.truncate(depth.1);
                drop(clip);
            },
        )
    }

    /// Apply a relative placement across descendant visits.
    pub fn element_offset<'a>(&self, offset: Point<Pixels>) -> PrepaintScope<'a>
    where
        'env: 'a,
    {
        let absolute = self.with(|window, _| window.element_offset() + offset);
        self.absolute_offset(absolute)
    }

    /// Set the absolute origin until the child and its descendants have completed.
    pub fn absolute_offset<'a>(&self, origin: Point<Pixels>) -> PrepaintScope<'a>
    where
        'env: 'a,
    {
        self.scope(
            |window, _| {
                let depth = window.element_offset_stack.len();
                window.element_offset_stack.push(origin);
                depth
            },
            |window, _, depth| window.element_offset_stack.truncate(depth),
        )
    }

    /// Apply an exact relative placement across descendant visits.
    pub fn exact_offset<'a>(&self, offset: Point<Pixels>) -> PrepaintScope<'a>
    where
        'env: 'a,
    {
        self.scope(
            |window, _| {
                let depth = (
                    window.element_offset_stack.len(),
                    window.exact_element_offset_depth,
                );
                window.exact_element_offset_depth += 1;
                let absolute = window.element_offset() + offset;
                window.element_offset_stack.push(absolute);
                depth
            },
            |window, _, depth| {
                window.element_offset_stack.truncate(depth.0);
                window.exact_element_offset_depth = depth.1;
            },
        )
    }

    /// Keep transformed hit geometry active across descendant visits.
    pub fn hitbox_transform<'a>(&self, matrix: crate::TransformationMatrix) -> PrepaintScope<'a>
    where
        'env: 'a,
    {
        self.scope(
            |window, _| window.enter_hitbox_transform(matrix),
            |window, _, mut saved| window.exit_hitbox_transform(&mut saved),
        )
    }

    /// Activate a measured subtree across descendant visits.
    pub fn retained_layout<'a>(&self, retained: &crate::RetainedLayout) -> PrepaintScope<'a>
    where
        'env: 'a,
    {
        self.scope(
            |window, _| window.enter_retained_prepaint(retained),
            |window, _, outer| window.exit_retained_prepaint(outer),
        )
    }
}

impl crate::Window {
    pub(crate) fn invalidate_prepaint_continuation(&self) {
        self.paint_pass.invalidate();
    }
}
