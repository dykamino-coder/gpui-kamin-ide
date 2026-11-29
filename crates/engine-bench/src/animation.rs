//! Explicit animation input and bounded per-document frame diagnostics.

use super::{args::Args, view::View};
use gpui::{AsyncApp, WindowHandle};
use kamin_html::AnimationFrame;
use serde_json::{Value, json};

pub(super) fn prepare(
    cx: &mut AsyncApp,
    window: WindowHandle<View>,
    args: &Args,
    index: usize,
) -> Result<(), Box<dyn std::error::Error>> {
    let elapsed = (args.mode != super::args::Mode::Smooth)
        .then_some(())
        .and_then(|()| args.animation_time(index));
    window.update(cx, |view, _, _| {
        view.animation_elapsed = elapsed;
        view.doc.set_animation_elapsed(elapsed);
    })?;
    Ok(())
}

/// `--pointer X,Y`: one platform pointer move before the first frame, so hover
/// styles and their transitions start there, as a mouse resting on the page.
pub(super) fn place_pointer(
    cx: &mut AsyncApp,
    window: WindowHandle<View>,
    args: &Args,
) -> Result<(), Box<dyn std::error::Error>> {
    let Some((x, y)) = args.pointer else {
        return Ok(());
    };
    // The window, not its root view: the pointer listener updates the view,
    // which restyles the hovered element before the next frame.
    gpui::AppContext::update_window(cx, window.into(), |_, window, cx| {
        let event = gpui::MouseMoveEvent {
            position: gpui::point(gpui::px(x), gpui::px(y)),
            pressed_button: None,
            modifiers: gpui::Modifiers::default(),
        };
        window.dispatch_event(gpui::PlatformInput::MouseMove(event), cx);
    })?;
    Ok(())
}

pub(super) fn journal(frame: Option<AnimationFrame>) -> Value {
    let Some(frame) = frame else {
        return Value::Null;
    };
    json!({
        "window_id": frame.window_id,
        "frame_serial": frame.frame_serial,
        "source": frame.source.as_str(),
        "elapsed": {"seconds": frame.elapsed.as_secs(), "nanoseconds": frame.elapsed.subsec_nanos()},
        "elapsed_ms": frame.elapsed.as_secs_f64() * 1000.0,
        "keyframe_samples": frame.keyframe_samples,
        "time_dependent": frame.time_dependent,
        "next_frame_causes": {
            "keyframes": frame.keyframe_requested,
        },
    })
}
