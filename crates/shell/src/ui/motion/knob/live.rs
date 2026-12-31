//! One clock moves the track and the thumb already in the scene. A press,
//! release or value update during the trip must not start a second loop.

use super::*;
use std::rc::Rc;

pub(super) struct View(Rc<RefCell<Motion>>);

impl View {
    pub(super) fn new(motion: Motion) -> Self {
        Self(Rc::new(RefCell::new(motion)))
    }

    pub(super) fn update(&mut self, on: bool, faded: bool, track: (Rgba, Rgba, Rgba)) {
        let mut motion = self.0.borrow_mut();
        (motion.on, motion.faded, motion.track) = (on, faded, track);
    }

    fn start(&self, window: &Window) {
        let mut state = self.0.borrow_mut();
        if state.running || !state.advance() {
            return;
        }
        state.running = true;
        let weak = Rc::downgrade(&self.0);
        super::super::go(window, move |_| {
            let Some(state) = weak.upgrade() else {
                return false;
            };
            let mut state = state.borrow_mut();
            state.running = state.advance();
            state.running
        });
    }
}

impl Motion {
    fn color(&self) -> Rgba {
        super::super::blend(self.track.0, self.track.1, self.fill.at.clamp(0.0, 1.0))
    }

    pub(super) fn thumb(&self, bounds: Bounds<Pixels>) -> (Bounds<Pixels>, Pixels, Rgba) {
        let (middle, width, height) = self.shape();
        let origin = bounds.origin + point(px(middle - width / 2.0), px((HEIGHT - height) / 2.0));
        let mut ink = self.track.2;
        if self.faded {
            ink.a *= kamin_metrics::controls::DISABLED_OPACITY;
        }
        (
            Bounds::new(origin, size(px(width), px(height))),
            px(height / 2.0),
            ink,
        )
    }
}

/// Match the host quad's device-pixel corners when it hands back to the scene.
/// Snap after deriving the thumb so fractional layout cannot shift it twice.
pub(super) fn pixel_bounds(area: Bounds<Pixels>, scale: f32) -> Bounds<Pixels> {
    let snap = |v: Pixels| px((f32::from(v) * scale).round() / scale);
    Bounds::from_corners(
        point(snap(area.left()), snap(area.top())),
        point(snap(area.right()), snap(area.bottom())),
    )
}

impl Render for View {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        PRESSED.with_borrow_mut(|views| views.insert(self.0.borrow().id.clone(), cx.entity_id()));
        self.start(window);
        let state = self.0.clone();
        canvas(
            |_, _, _| {},
            move |area: Bounds<Pixels>, (), window, _| {
                let radius = px(HEIGHT / 2.0);
                if !state.borrow().running {
                    let at = state.borrow();
                    let (thumb, arc, ink) = at.thumb(area);
                    let scale = window.scale_factor();
                    let area = pixel_bounds(area, scale);
                    let thumb = pixel_bounds(thumb, scale);
                    window.paint_quad(gpui::fill(area, at.color()).corner_radii(radius));
                    window.paint_quad(gpui::fill(thumb, ink).corner_radii(arc));
                    return;
                }
                let track = state.clone();
                let opacity = window.element_opacity();
                window.paint_moving_quad(
                    area,
                    Rc::new(move || {
                        let mut color = track.borrow().color();
                        color.a *= opacity;
                        Some((area, radius, color.into()))
                    }),
                );
                window.paint_moving_quad(
                    area,
                    Rc::new(move || {
                        let (thumb, arc, mut ink) = state.borrow().thumb(area);
                        ink.a *= opacity;
                        Some((thumb, arc, ink.into()))
                    }),
                );
            },
        )
        .size_full()
    }
}
