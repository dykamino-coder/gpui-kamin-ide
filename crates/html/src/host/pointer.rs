//! Pointer input of a host that owns a `Document`: its boxes record hit
//! entries in the document's key space as they paint
//! (`paint::box_tree::styled`), and the host's listener hovers the element
//! the window's query finds under the pointer (`gpui::Window::element_at`),
//! restyling what reads `:hover`/`:active`, and sets the cursor that
//! element asks for. No box carries a listener or a hitbox, so replayed
//! records stay replayable and a frame inserts no hitbox per box.

use crate::Document;
use crate::hooks::{IntoHooked, Wrap};
use gpui::{
    AnyElement, App, Bounds, Context, CursorStyle, DispatchPhase, Hitbox, HitboxBehavior,
    IntoElement, MouseButton, MouseDownEvent, MouseMoveEvent, MouseUpEvent, Pixels, Point,
    WeakEntity, Window,
};

/// What the pointer did.
#[derive(Clone, Copy)]
enum Input {
    Move(Option<u64>),
    Press(bool),
}

/// Feed `input` to `doc`; `true` when a state changed.
fn feed(doc: &mut Document, input: Input) -> bool {
    match input {
        Input::Move(key) => doc.sync_pointer(key),
        Input::Press(down) => doc.press_pointer(down),
    }
    .unwrap_or(false)
}

/// `root` (holding the document's boxes) with the listeners that feed the
/// pointer to the document of the view (`doc`): moves hover, the primary
/// button activates. The wrapper adds no layout node; one hitbox over its
/// bounds tells whether the pointer reaches the document (no window content
/// covers it) and carries the cursor of the element under it.
pub fn with_pointer<V: 'static>(
    root: impl IntoElement,
    cx: &mut Context<V>,
    doc: fn(&mut V) -> &mut Document,
) -> AnyElement {
    let view = cx.entity().downgrade();
    Pointered {
        root: root.into_any_element(),
        hitbox: None,
        space: Box::new({
            let view = view.clone();
            move |cx| {
                view.update(cx, |view, _| doc(view).pointer_space())
                    .unwrap_or(0)
            }
        }),
        paint: Box::new(move |window, cx, hitbox, paint| {
            paint_pointer_target(window, cx, view.clone(), doc, hitbox, paint)
        }),
    }
    .hooked()
}

/// Paints a document as a pointer target (`paint_pointer_target`).
type PaintTarget =
    Box<dyn Fn(&mut Window, &mut App, Option<&Hitbox>, &mut dyn FnMut(&mut Window, &mut App))>;

/// The element of `with_pointer`.
struct Pointered {
    root: AnyElement,
    hitbox: Option<Hitbox>,
    /// The document's key space (paint records made in prepaint record
    /// their entries in it too).
    space: Box<dyn Fn(&mut App) -> u64>,
    paint: PaintTarget,
}

impl Wrap for Pointered {
    fn paint_boundary(&self) -> bool {
        true
    }

    fn child(&mut self) -> &mut AnyElement {
        &mut self.root
    }

    fn prepaint(&mut self, bounds: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        // Behind the document's own hitboxes (its scrollers).
        self.hitbox = Some(window.insert_hitbox(bounds, HitboxBehavior::Normal));
        let space = (self.space)(cx);
        let root = &mut self.root;
        window.with_hit_space(space, |window| root.prepaint(window, cx));
    }

    fn paint(&mut self, _: Bounds<Pixels>, window: &mut Window, cx: &mut App) {
        let root = &mut self.root;
        (self.paint)(window, cx, self.hitbox.as_ref(), &mut |window, cx| {
            root.paint(window, cx)
        });
    }
}

/// When the pointer reaches the document (`reach`, the host's hitbox: no
/// window content above it takes the pointer), the element of its space
/// under `position` (`None` over no box: the document element, key 0 for
/// `Document::sync_pointer`); `None` when it does not reach it. A host
/// without a hitbox has no bounds of its own: its document is only where it
/// painted, and a pointer over none of its boxes (or off the window) does
/// not reach it.
fn target(
    window: &mut Window,
    space: u64,
    reach: Option<&Hitbox>,
    position: Point<Pixels>,
) -> Option<Option<gpui::HitTarget>> {
    match reach {
        Some(hitbox) => hitbox
            .id
            .should_handle_scroll(window)
            .then(|| window.element_at(position, space)),
        None => window.element_at(position, space).map(Some),
    }
}

/// The key `Document::sync_pointer` takes for `target`.
fn sync_key(target: Option<Option<gpui::HitTarget>>) -> Option<u64> {
    target.map(|t| t.map_or(0, |t| t.key))
}

/// Paint the document of `view` (`paint`) as a pointer target and register
/// the listeners that feed it the pointer for this frame: its boxes record
/// their entries in the document's key space; after they painted, the
/// element under a still pointer is found in what they painted, so a frame
/// that moved the content under it (a scroll, a layout change) hovers the
/// new target before the next frame, as a browser updates the hover after
/// the content moved, and sets that element's cursor over `hitbox`.
pub fn paint_pointer_target<V: 'static>(
    window: &mut Window,
    cx: &mut App,
    view: WeakEntity<V>,
    doc: fn(&mut V) -> &mut Document,
    hitbox: Option<&Hitbox>,
    paint: &mut dyn FnMut(&mut Window, &mut App),
) {
    let space = view
        .update(cx, |view, _| doc(view).pointer_space())
        .unwrap_or(0);
    window.with_hit_space(space, |window| paint(window, cx));
    let under = target(window, space, hitbox, window.mouse_position());
    if let (Some(hitbox), Some(Some(under))) = (hitbox, under) {
        // A text target already carries its resolved cursor, including auto.
        // Control cursors (resize corners) retain their higher priority.
        let (cursor, class) = match under.cursor {
            Some(cursor) => (cursor, gpui::CursorClass::Element),
            None => (CursorStyle::Arrow, gpui::CursorClass::Text),
        };
        window.set_cursor_style_of(cursor, hitbox, class);
    }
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
                let changed = feed(doc(view), input);
                if changed {
                    cx.notify();
                }
                changed
            });
            if changed.unwrap_or(false) {
                kamin_style::journal::draw_request(|| match input {
                    Input::Move(_) => "a pointer move changed :hover".into(),
                    Input::Press(_) => "a pointer press changed :active".into(),
                });
                window.refresh();
            }
        });
    }
    let key = sync_key(under);
    let stale = view.update(cx, |view, _| doc(view).pointer_stale(key));
    if stale.unwrap_or(false) {
        let view = view.clone();
        window.on_next_frame(move |window, cx| on(&view, doc, Input::Move(key), window, cx));
    }
    let moved = view.clone();
    let reach = hitbox.cloned();
    window.on_mouse_event(move |e: &MouseMoveEvent, phase, window, cx| {
        if phase == DispatchPhase::Bubble {
            let key = sync_key(target(window, space, reach.as_ref(), e.position));
            on(&moved, doc, Input::Move(key), window, cx);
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
