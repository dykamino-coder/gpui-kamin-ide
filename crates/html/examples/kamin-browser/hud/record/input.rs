//! The owner's actions a session records: pointer moves (thinned), hover in
//! and out of page elements, presses, wheel turns, keys, resizes and page
//! opens; a session's start and end in the panel. The window's listeners
//! exist only while a session records.

use super::Recorder;
use crate::app::Browser;
use gpui::{
    Context, DispatchPhase, IntoElement, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels,
    Point, ScrollDelta, ScrollWheelEvent, Styled, Window,
};
use serde_json::{Value, json};
use std::time::Instant;

/// An element of the page as the session names it.
fn element(e: &kamin_html::PointedElement) -> Value {
    json!({"node": e.key, "tag": e.tag, "id": e.id, "classes": e.classes, "role": e.role,
        "text": e.text})
}

/// An invisible full-window element whose paint registers the listeners
/// that feed the browser's recorder.
pub fn listeners(cx: &mut Context<Browser>) -> impl IntoElement {
    let view = cx.entity().downgrade();
    gpui::canvas(
        |_, _, _| (),
        move |_, _, window, _| {
            let v = view.clone();
            window.on_mouse_event(move |e: &MouseMoveEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture {
                    let _ = v.update(cx, |b, cx| b.record_pointer("move", e.position, window, cx));
                }
            });
            let v = view.clone();
            window.on_mouse_event(move |e: &MouseDownEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture {
                    let _ = v.update(cx, |b, cx| {
                        b.record_pointer("press", e.position, window, cx)
                    });
                }
            });
            let v = view.clone();
            window.on_mouse_event(move |e: &MouseUpEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture {
                    let _ = v.update(cx, |b, cx| {
                        b.record_pointer("release", e.position, window, cx)
                    });
                }
            });
            let v = view;
            window.on_mouse_event(move |e: &ScrollWheelEvent, phase, window, cx| {
                if phase == DispatchPhase::Capture {
                    let delta = match e.delta {
                        ScrollDelta::Pixels(p) => json!({"px": [f32::from(p.x), f32::from(p.y)]}),
                        ScrollDelta::Lines(l) => json!({"lines": [l.x, l.y]}),
                    };
                    let at = [f32::from(e.position.x), f32::from(e.position.y)];
                    let _ = v.update(cx, |b, cx| {
                        let target = b.pointed(e.position, window, cx).as_ref().map(element);
                        b.record(|r, now| {
                            r.action(
                                "wheel",
                                now,
                                json!({"at": at, "delta": delta, "target": target}),
                            )
                        })
                    });
                }
            });
        },
    )
    .absolute()
    .size_full()
}

impl crate::hud::Hud {
    /// Begin recording into `r`: draws and frames from before it are dropped.
    pub fn begin_record(&mut self, r: Recorder) {
        self.recorder = Some(r);
        self.watch();
        let _ = kamin_html::why::take_frame_summaries();
        let _ = self.frames.drain(false);
        self.panel.clear();
    }

    /// End the session after writing its last frames, draws and waiting
    /// actions; its last part.
    pub fn stop_record(&mut self) -> Option<std::path::PathBuf> {
        let r = self.recorder.as_mut()?;
        r.last_frames(self.frames.drain(true), &std::mem::take(&mut self.panel));
        let path = self.recorder.take().map(Recorder::stop);
        self.watch();
        path
    }

    /// The panel's tick invalidated the window between `from` and now.
    pub fn panel_notified(&mut self, from: Instant) {
        if self.recorder.is_some() {
            self.panel.push((from, Instant::now()));
        }
    }
}

/// A closed window drops its browser: a session still writes its last
/// frames and its end.
impl Drop for crate::hud::Hud {
    fn drop(&mut self) {
        self.stop_record();
    }
}

impl Browser {
    /// Run `f` on the recorder when a session records.
    pub fn record(&mut self, f: impl FnOnce(&mut Recorder, Instant)) {
        if let Some(r) = self.hud.recorder.as_mut() {
            f(r, Instant::now());
        }
    }

    /// The element of the page under `position`, as the window's hit query finds it.
    fn pointed(
        &self,
        position: Point<Pixels>,
        window: &mut Window,
        cx: &gpui::App,
    ) -> Option<kamin_html::PointedElement> {
        let doc = self.page.as_ref()?.read(cx).document();
        let key = window.element_at(position, doc.pointer_space())?.key;
        doc.pointed(key)
    }

    fn record_pointer(
        &mut self,
        action: &str,
        position: Point<Pixels>,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let now = Instant::now();
        let Some(r) = self.hud.recorder.as_mut() else {
            return;
        };
        let moved = action == "move";
        if moved && !r.thin_move(now) {
            return;
        }
        let at = [f32::from(position.x), f32::from(position.y)];
        let pointed = self.pointed(position, window, cx);
        let Some(r) = self.hud.recorder.as_mut() else {
            return;
        };
        let key = pointed.as_ref().map(|e| e.key);
        if key != r.under {
            let out = r.under;
            r.under = key;
            let target = pointed.as_ref().map(element);
            r.action("hover", now, json!({"at": at, "out": out, "in": target}));
        }
        if !moved {
            r.action(
                action,
                now,
                json!({"at": at, "target": pointed.as_ref().map(element)}),
            );
        } else {
            r.action("move", now, json!({"at": at}));
        }
    }

    /// A key the browser saw (its own shortcuts included).
    pub fn record_key(&mut self, event: &gpui::KeyDownEvent) {
        let key = event.keystroke.unparse();
        self.record(|r, now| r.action("key", now, json!({"key": key})));
    }

    /// Start or stop a session (button and F9).
    pub fn toggle_record(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if let Some(saved) = self.hud.stop_record() {
            self.hud.note = Some(format!("RECORD saved {}", saved.display()));
        } else {
            let header = super::header(self.current.as_deref(), self.viewport, window, cx);
            match Recorder::start(header) {
                Ok(r) => {
                    self.hud.note = Some(format!("RECORD to {}", r.path.display()));
                    self.hud.begin_record(r);
                }
                Err(error) => self.hud.note = Some(format!("RECORD failed: {error}")),
            }
        }
        if self.hud_task.is_none() && self.hud.recorder.is_some() {
            self.hud_task = Some(crate::hud::start(window, cx));
        }
        cx.notify();
    }
}
