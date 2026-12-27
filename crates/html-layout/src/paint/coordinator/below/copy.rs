//! Boxes below the flow that leave a copy of a fragmentation stack's child.
//!
//! A stack paints each copy under its slice (and the matrix of its sheet), or
//! records the main copy and places the record in every piece. A box of a
//! context around the stack paints before the stack does, so it takes along
//! how the stack paints what lies in the copy (`InCopy`), and its place from
//! where the copy begins.

use super::*;

/// Paints as the stack paints one copy: all of its slices and matrices, none
/// of the copy's own content.
pub(crate) type InCopy = Rc<dyn Fn(Content<'_>, &mut Window, &mut App)>;
pub(crate) type Content<'a> = &'a mut dyn FnMut(&mut Window, &mut App);

/// A copy whose content prepaints now.
pub(crate) struct Copy {
    /// The stack's place in the context, or in the copy around it.
    stack: PrepaintPlace,
    around: Option<Rc<Copy>>,
    in_copy: InCopy,
    base: Cell<PlaceBase>,
    /// The contexts open around the stack.
    depth: usize,
}

/// Where a box left its context from.
pub(super) struct Place {
    copy: Option<Rc<Copy>>,
    own: PrepaintPlace,
}

/// A copy is about to prepaint; none without a stacking context around it.
#[inline(never)]
pub(crate) fn enter(window: &Window, in_copy: impl FnOnce() -> InCopy) -> Option<Rc<Copy>> {
    let contexts = window.render_context::<Contexts>()?;
    let open = contexts.open.borrow();
    let below = open.last()?;
    let around = contexts.copy(open.len());
    let copy = Rc::new(Copy {
        stack: window.prepaint_place(base(below, around.as_ref())),
        around,
        in_copy: in_copy(),
        base: Cell::default(),
        depth: open.len(),
    });
    contexts.copies.borrow_mut().push(copy.clone());
    Some(copy)
}

/// The content of `copy` begins here: the segments of its record are open.
#[inline(never)]
pub(crate) fn begin(copy: Option<&Rc<Copy>>, window: &Window) {
    if let Some(copy) = copy {
        copy.base.set(window.place_base());
    }
}

/// The copy has prepainted.
#[inline(never)]
pub(crate) fn leave(copy: Option<Rc<Copy>>, window: &Window) {
    if copy.is_some()
        && let Some(contexts) = window.render_context::<Contexts>()
    {
        contexts.copies.borrow_mut().pop();
    }
}

fn base(below: &Below, copy: Option<&Rc<Copy>>) -> PlaceBase {
    copy.map_or_else(|| below.base.get(), |copy| copy.base.get())
}

impl Contexts {
    /// The innermost copy inside the innermost of `open` contexts.
    fn copy(&self, open: usize) -> Option<Rc<Copy>> {
        (self.copies.borrow().last())
            .filter(|copy| copy.depth == open)
            .cloned()
    }

    /// The place of the element prepainting now in `below`, the innermost of
    /// `open` contexts.
    pub(super) fn place(&self, below: &Below, open: usize, window: &Window) -> Place {
        let copy = self.copy(open);
        let own = window.prepaint_place(base(below, copy.as_ref()));
        Place { copy, own }
    }
}

impl Place {
    /// A scroll container lies between the context and the box.
    pub(super) fn scrolled(&self) -> bool {
        let copies = std::iter::successors(self.copy.as_deref(), |copy| copy.around.as_deref());
        self.own.scrolled() || copies.into_iter().any(|copy| copy.stack.scrolled())
    }

    /// Paint `content` at the place, from where the context begins to paint.
    pub(super) fn paint(&self, content: Content<'_>, window: &mut Window, cx: &mut App) {
        paint_in(self.copy.as_deref(), &self.own, content, window, cx);
    }
}

fn paint_in(
    copy: Option<&Copy>,
    place: &PrepaintPlace,
    content: Content<'_>,
    window: &mut Window,
    cx: &mut App,
) {
    let mut placed =
        |window: &mut Window, cx: &mut App| window.with_prepaint_place(place, |w| content(w, cx));
    let Some(copy) = copy else {
        return placed(window, cx);
    };
    let mut stack = |window: &mut Window, cx: &mut App| (copy.in_copy)(&mut placed, window, cx);
    paint_in(copy.around.as_deref(), &copy.stack, &mut stack, window, cx);
}
