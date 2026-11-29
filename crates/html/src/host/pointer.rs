//! Pointer input of a host that owns a `Document`: the boxes' hitboxes name
//! their elements (`paint::box_tree::styled`), and the host's listener
//! hovers the element of the frontmost one under the pointer, restyling what
//! reads `:hover`/`:active`. No box carries a listener, so replayed records
//! stay replayable.

use crate::Document;
use gpui::{
    AnyElement, App, Bounds, Context, DispatchPhase, Element, ElementId, GlobalElementId,
    InspectorElementId, IntoElement, LayoutId, MouseButton, MouseDownEvent, MouseMoveEvent,
    MouseUpEvent, Pixels, WeakEntity, Window,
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
        listen: Box::new(move |window| listen_pointer(window, view.clone(), doc)),
    }
    .into_any_element()
}

/// The element of `with_pointer`.
struct Pointered {
    root: AnyElement,
    listen: Box<dyn Fn(&mut Window)>,
}

impl IntoElement for Pointered {
    type Element = Self;
    fn into_element(self) -> Self {
        self
    }
}

impl Element for Pointered {
    type RequestLayoutState = ();
    type PrepaintState = ();

    fn id(&self) -> Option<ElementId> {
        None
    }

    fn source_location(&self) -> Option<&'static std::panic::Location<'static>> {
        None
    }

    fn request_layout(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        window: &mut Window,
        cx: &mut App,
    ) -> (LayoutId, ()) {
        (self.root.request_layout(window, cx), ())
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
        self.root.prepaint(window, cx);
    }

    fn paint(
        &mut self,
        _: Option<&GlobalElementId>,
        _: Option<&InspectorElementId>,
        _: Bounds<Pixels>,
        _: &mut (),
        _: &mut (),
        window: &mut Window,
        cx: &mut App,
    ) {
        (self.listen)(window);
        self.root.paint(window, cx);
    }
}
/// The listeners of `with_pointer`, registered by the paint of a host
/// element for this frame.
pub fn listen_pointer<V: 'static>(
    window: &mut Window,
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
