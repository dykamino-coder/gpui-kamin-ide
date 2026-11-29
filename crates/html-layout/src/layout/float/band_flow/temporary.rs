//! Числовой результат пробы переживает её элементы и отдельный layout engine.

use super::Probe;

impl Probe<'_> {
    pub(super) fn temporary_layout<T>(&mut self, run: impl FnOnce(&mut Probe<'_>) -> T) -> T {
        let Self {
            window,
            cx,
            paint,
            build,
            vert,
            fragment,
            clamp,
            positioning,
            last_geometry,
            last_clamp,
            last_overflow,
            engine: _,
            last_prepared: _,
        } = self;
        let (result, geometry, clamped, overflow) = gpui::with_temporary_element_arena(|| {
            window.with_nested_layout(|window| {
                let mut probe = Probe::new(
                    window,
                    cx,
                    *vert,
                    fragment.as_ref(),
                    paint.clone(),
                    super::fragment::ProbeScopes {
                        clamp: clamp.clone(),
                        positioning: positioning.clone(),
                    },
                    *build,
                );
                let result = run(&mut probe);
                (
                    result,
                    probe.last_geometry,
                    probe.last_clamp,
                    probe.last_overflow,
                )
            })
        });
        *last_geometry = geometry;
        *last_clamp = clamped;
        *last_overflow = overflow;
        result
    }
}
