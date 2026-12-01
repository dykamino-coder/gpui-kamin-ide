//! The owner's actions a session records: pointer moves (thinned), hover in
//! and out of page elements, presses, wheel turns, keys, resizes and page
//! opens. The window's listeners exist only while a session records.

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
            let v = view.clone();
            window.on_mouse_event(move |e: &ScrollWheelEvent, phase, _, cx| {
                if phase == DispatchPhase::Capture {
                    let delta = match e.delta {
                        ScrollDelta::Pixels(p) => json!({"px": [f32::from(p.x), f32::from(p.y)]}),
                        ScrollDelta::Lines(l) => json!({"lines": [l.x, l.y]}),
                    };
                    let at = [f32::from(e.position.x), f32::from(e.position.y)];
                    let _ = v.update(cx, |b, _| {
                        b.record(|r, now| r.action("wheel", now, json!({"at": at, "delta": delta})))
                    });
                }
            });
        },
    )
    .absolute()
    .size_full()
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
        match self.hud.recorder.take() {
            Some(r) => self.hud.note = Some(format!("RECORD saved {}", r.stop().display())),
            None => {
                let header = super::header(self.current.as_deref(), self.viewport, window, cx);
                match Recorder::start(header) {
                    Ok(r) => {
                        self.hud.note = Some(format!("RECORD to {}", r.path.display()));
                        self.hud.recorder = Some(r);
                    }
                    Err(error) => self.hud.note = Some(format!("RECORD failed: {error}")),
                }
            }
        }
        self.hud.watch();
        if self.hud_task.is_none() && self.hud.recorder.is_some() {
            self.hud_task = Some(crate::hud::start(window, cx));
        }
        cx.notify();
    }
}
