//! Things that move: a highlight that travels with the pointer and the knob of a
//! switch. Each is a view that is drawn alone (`gpui::isolated`): while it moves
//! the rest of the window is taken from the last frame, and when it has arrived
//! no more frames are asked for.

pub(crate) mod adaptive;
pub(crate) mod bloom;
mod footprint;
pub(crate) mod glide;
pub(crate) mod knob;
pub(crate) mod layout;
mod spring;
mod track;
pub(crate) mod turn;
mod way;

use gpui::{Context, Rgba, Window};
use std::time::{Duration, Instant};

use kamin_metrics::controls::{FAST_FRAME_MS, SLOW_FRAME_MS};

fn interval() -> Duration {
    Duration::from_millis(if crate::web::software_render() {
        SLOW_FRAME_MS
    } else {
        FAST_FRAME_MS
    })
}

/// The time between the frames of one movement.
#[derive(Default)]
struct Clock(Option<Instant>);

impl Clock {
    /// Seconds since the last frame; the first one counts as an ordinary frame.
    /// On a busy machine frames are rare: the movement takes no longer for it
    /// (the springs are counted in short steps anyway).
    fn tick(&mut self) -> f32 {
        let now = Instant::now();
        let last = self.0.replace(now);
        last.map_or(0.016, |last| (now - last).as_secs_f32().clamp(0.001, 0.5))
    }

    fn stop(&mut self) {
        self.0 = None;
    }
}

/// The person wants no motion: everything stands in its place at once.
pub(crate) fn at_once() -> bool {
    cfg!(test) || crate::win_integration::reduce_motion()
}

/// Windows, pages and tooltips appear in one step: every frame of their opening
/// paints a large part of the window, which is dear without a graphics card. A
/// ground that glides within its strip is small and goes on moving.
pub(crate) fn large_at_once() -> bool {
    at_once() || crate::web::software_render()
}

pub(super) fn blend(from: Rgba, to: Rgba, share: f32) -> Rgba {
    let of = |from: f32, to: f32| from + (to - from) * share;
    Rgba {
        r: of(from.r, to.r),
        g: of(from.g, to.g),
        b: of(from.b, to.b),
        a: of(from.a, to.a),
    }
}

/// Call `step` for every frame until it says that everything has arrived. These
/// frames only move the live parts of the one on the screen
/// (`Window::paint_moving_quad`, `Window::paint_live_group`): no view is drawn.
fn go(window: &Window, step: impl FnMut(&mut Window) -> bool + 'static) {
    fn next(window: &Window, last: Instant, mut step: Box<dyn FnMut(&mut Window) -> bool>) {
        window.on_next_frame(move |window, _| {
            let now = Instant::now();
            if now - last < interval() {
                return next(window, last, step);
            }
            let more = step(window);
            window.refresh_live();
            if more {
                next(window, now, step);
            }
        });
    }
    crate::web::diag_why::tick("frame-request/motion");
    next(window, Instant::now(), Box::new(step));
}

/// Ask for the next frame of the view that is being drawn, and of it alone.
pub(crate) fn next_frame<V: 'static>(window: &Window, cx: &Context<V>) {
    request(window, cx.entity_id());
}

fn request(window: &Window, view: gpui::EntityId) {
    if crate::web::software_render() {
        crate::ui::anim_tick::step_for_view(view, SLOW_FRAME_MS);
    } else {
        crate::web::diag_why::tick("frame-request/motion");
        // The isolated knob is a view, so a live-quad refresh cannot advance
        // it. Skip early callbacks without invalidating the view.
        fn wake(window: &Window, view: gpui::EntityId, start: Instant) {
            window.on_next_frame(move |window, cx| {
                if start.elapsed() >= interval() {
                    cx.notify(view);
                } else {
                    wake(window, view, start);
                }
            });
        }
        wake(window, view, Instant::now());
    }
}
