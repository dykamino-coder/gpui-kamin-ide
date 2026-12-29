//! A passenger of a strip samples its tracks. No independent timer or spring.

use super::Strip;
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, ElementId, GlobalElementId, InspectorElementId, LayoutId, LiveEffect,
    LiveSample, Pixels, Rgba, ScaledPixels, SharedString, TransformationMatrix, Window, div, px,
};
use std::rc::Rc;

impl Strip {
    pub(crate) fn bounds(self, key: &str) -> Option<[f32; 4]> {
        let cells = self.state();
        let at = cells.borrow().cells.get(key)?.bounds;
        Some([
            at.origin.x.into(),
            at.origin.y.into(),
            at.size.width.into(),
            at.size.height.into(),
        ])
    }

    /// Crossing the gap into a floating row action keeps the same destination.
    /// Row events win over a late leave event from the previous panel.
    pub(crate) fn accompany(self, key: &str, inside: bool, cx: &mut App) {
        let state = self.state();
        let mut state = state.borrow_mut();
        if inside {
            state.companion = Some(key.to_owned().into());
        } else if state.companion.as_deref() == Some(key) {
            state.companion = None;
        }
        if let Some(id) = state.view {
            cx.defer(move |cx| cx.notify(id));
        }
    }

    pub(crate) fn displacement(self, key: &str) -> f32 {
        let state = self.state();
        let held = state.borrow();
        if held.hover.of.as_deref() == Some(key) && held.hover.is_shown() {
            held.hover.offset()
        } else {
            0.0
        }
    }

    pub(crate) fn label(self, key: SharedString, name: SharedString, color: Rgba) -> AnyElement {
        let state = self.state();
        let lit = div()
            .absolute()
            .inset_0()
            .text_color(color)
            .child(name.clone());
        div()
            .relative()
            .child(name)
            .child(self.passenger(lit, move || Sample {
                opacity: state.borrow().coverage(&key, self.axis),
                ..Default::default()
            }))
            .into_any_element()
    }

    pub(crate) fn passenger(
        self,
        child: impl IntoElement,
        sample: impl Fn() -> Sample + 'static,
    ) -> AnyElement {
        Passenger {
            child: child.into_any_element(),
            sample: Rc::new(sample),
        }
        .into_any_element()
    }
}

pub(crate) struct Sample {
    pub(crate) y: f32,
    pub(crate) x: f32,
    pub(crate) width: f32,
    pub(crate) opacity: f32,
}

impl Default for Sample {
    fn default() -> Self {
        Self {
            y: 0.0,
            x: 0.0,
            width: 1.0,
            opacity: 1.0,
        }
    }
}

struct Effect {
    sample: Rc<dyn Fn() -> Sample>,
    scale: f32,
    left: f32,
    area: Bounds<ScaledPixels>,
}

impl LiveEffect for Effect {
    fn sample(&self, _: &App) -> LiveSample {
        let s = (self.sample)();
        let mut transform = TransformationMatrix::unit().scale(gpui::size(s.width, 1.0));
        transform.translation = [
            (s.x + self.left * (1.0 - s.width)) * self.scale,
            s.y * self.scale,
        ];
        LiveSample {
            transform,
            opacity: s.opacity,
            running: false,
        }
    }

    fn reach(&self, ink: Bounds<ScaledPixels>) -> Option<Bounds<ScaledPixels>> {
        let s = (self.sample)();
        // A glass cut contains a masked window-sized image. Its raw ink
        // cannot determine the size of a moving layer.
        let ink = ink.intersect(&self.area);
        let extra = gpui::point(
            ink.size.width * (s.width - 1.0).abs() + px(s.x.abs()).scale(self.scale),
            px(s.y.abs() * 1.1).scale(self.scale),
        );
        Some(Bounds::new(
            ink.origin - extra,
            gpui::size(
                ink.size.width + extra.x * 2.0,
                ink.size.height + extra.y * 2.0,
            ),
        ))
    }
}

struct Passenger {
    child: AnyElement,
    sample: Rc<dyn Fn() -> Sample>,
}

impl IntoElement for Passenger {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}

impl gpui::Element for Passenger {
    type RequestLayoutState = ();
    type PrepaintState = ();
    fn id(&self) -> Option<ElementId> {
        None
    }
    fn source_location(&self) -> Option<&'static core::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        (self.child.request_layout(window, cx), ())
    }
    fn prepaint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        self.child.prepaint(window, cx);
    }
    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        at: Bounds<Pixels>,
        _: &mut (),
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        let effect = Effect {
            sample: self.sample.clone(),
            scale: window.scale_factor(),
            left: at.origin.x.into(),
            area: at
                .dilate(px(crate::ui::shadows::MENU_BLEED))
                .scale(window.scale_factor()),
        };
        window.paint_live_group(Rc::new(effect), |window| self.child.paint(window, cx));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masked_backdrop_only_damages_the_swept_strip() {
        let rect = |x, y, w, h| Bounds::new(gpui::point(px(x), px(y)), gpui::size(px(w), px(h)));
        let area = rect(300., 360., 90., 32.).dilate(px(crate::ui::shadows::MENU_BLEED));
        for scale in [1., 1.25, 1.5] {
            let effect = Effect {
                sample: Rc::new(|| Sample {
                    y: -44.,
                    ..Default::default()
                }),
                scale,
                left: 300.,
                area: area.scale(scale),
            };
            let reached = effect
                .reach(rect(0., 0., 1920., 1080.).scale(scale))
                .unwrap();
            assert!(reached.size.width <= area.size.width.scale(scale));
            assert!(reached.size.height < px(220.).scale(scale));
            assert!(reached.origin.y <= (area.origin.y - px(44.)).scale(scale));
            assert!(reached.bottom() >= area.bottom().scale(scale));
        }
    }
}
