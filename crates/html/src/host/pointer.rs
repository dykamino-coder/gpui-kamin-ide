//! Pointer input of a host that owns a `Document`: the boxes' hitboxes name
//! their elements (`paint::box_tree::styled`), and the host's listener
//! hovers the element of the frontmost one under the pointer, restyling what
//! reads `:hover`/`:active`. No box carries a listener, so replayed records
//! stay replayable.

use crate::Document;
use crate::hooks::{IntoHooked, Wrap};
use gpui::{
    AnyElement, App, Bounds, Context, DispatchPhase, IntoElement, MouseButton, MouseDownEvent,
    MouseMoveEvent, MouseUpEvent, Pixels, WeakEntity, Window,
};

/// What the pointer did.
#[derive(Clone, Copy)]
enum Input {
    Move,
    Press(bool),
}

/// Feed `input` to `doc`; `true` when a state changed.
fn feed(doc: &mut Document, input: Input, window: &Window) -> bool {
    match input {
        Input::Move => doc.sync_pointer(window.hovered_owner()),
        Input::Press(down) => doc.press_pointer(down),
    }
    .unwrap_or(false)
}

/// `root` (holding the document's boxes) with the listeners that feed the
/// pointer to the document of the view (`doc`): moves hover, the primary
/// button activates. The wrapper adds no layout node; its listeners listen
/// to the window, not to a hitbox the document's root scroller may cover.
pub fn with_pointer<V: 'static>(
    root: impl IntoElement,
    cx: &mut Context<V>,
    doc: fn(&mut V) -> &mut Document,
) -> AnyElement {
    let view = cx.entity().downgrade();
    Pointered {
        root: root.into_any_element(),
        listen: Box::new(move |window, cx| listen_pointer(window, cx, view.clone(), doc)),
    }
    .hooked()
}

/// Registers the pointer listeners of a frame (`listen_pointer`).
type Listen = Box<dyn Fn(&mut Window, &mut App)>;

/// The element of `with_pointer`.
struct Pointered {
    root: AnyElement,
    listen: Listen,
}

impl Wrap for Pointered {
    fn child(&mut self) -> &mut AnyElement {
        &mut self.root
    }

    fn paint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        (self.listen)(window, cx);
        self.root.paint(window, cx);
    }
}
/// The listeners of `with_pointer`, registered by the paint of a host
/// element for this frame. A frame that moved the content under a still
/// pointer (a scroll, a layout change) hovers the new target before the
/// next frame, as a browser updates the hover after the content moved.
pub fn listen_pointer<V: 'static>(
    window: &mut Window,
    cx: &mut App,
    view: WeakEntity<V>,
    doc: fn(&mut V) -> &mut Document,
) {
    // The document restyles what the input changes and its retained frame
    // sees the new revision: the redraw is no unknown change of element state.
    fn on<V: 'static>(
        view: &WeakEntity<V>,
        doc: fn(&mut V) -> &mut Document,
        input: Input,
        window: &mut Window,
        cx: &mut App,
    ) {
        window.tracked_refresh(|window| {
            let changed = view.update(cx, |view, cx| {
                let changed = feed(doc(view), input, window);
                if changed {
                    cx.notify();
                }
                changed
            });
            if changed.unwrap_or(false) {
                window.refresh();
            }
        });
    }
    let under = window.hovered_owner();
    let stale = view.update(cx, |view, _| doc(view).pointer_stale(under));
    if stale.unwrap_or(false) {
        let view = view.clone();
        window.on_next_frame(move |window, cx| on(&view, doc, Input::Move, window, cx));
    }
    let moved = view.clone();
    window.on_mouse_event(move |_: &MouseMoveEvent, phase, window, cx| {
        if phase == DispatchPhase::Bubble {
            on(&moved, doc, Input::Move, window, cx);
        }
    });
    let pressed = view.clone();
    window.on_mouse_event(move |e: &MouseDownEvent, phase, window, cx| {
        if phase == DispatchPhase::Bubble && e.button == MouseButton::Left {
            on(&pressed, doc, Input::Press(true), window, cx);
        }
    });
    window.on_mouse_event(move |e: &MouseUpEvent, phase, window, cx| {
        if phase == DispatchPhase::Bubble && e.button == MouseButton::Left {
            on(&view, doc, Input::Press(false), window, cx);
        }
    });
}
