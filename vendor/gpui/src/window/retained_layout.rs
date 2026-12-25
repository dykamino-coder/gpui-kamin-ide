//! Сохранённое дерево независимой раскладки в пределах текущего кадра.

use super::{TaffyLayoutEngine, Window};
use std::{cell::RefCell, rc::Rc};

/// Цепочка идентификаторов независимо измеренного поддерева в текущем кадре.
/// Геометрией, клипами, стилем текста и rendered view владеет вызывающий код.
/// Снимок хранит только живых предков; копии разделяют неизменяемый срез.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct ElementIdContext(pub(super) Rc<[crate::ElementId]>);

/// Inputs inherited by an element constructed during deferred measurement.
/// Paint geometry, clips and effects remain owned by the current traversal.
#[derive(Clone)]
pub struct ElementLayoutContext {
    identity: ElementIdContext,
    /// Inherited text style and rem size: the scope every measure callback
    /// already runs in (`Window::measure_scope`).
    scope: super::text_style_scope::MeasureScope,
}

/// KaminIDE patch: a measured subtree keeps its layout IDs through paint.
/// The owner must drop it before the frame arena is reset.
#[derive(Clone)]
pub struct RetainedLayout(Rc<RefCell<Option<TaffyLayoutEngine>>>);

thread_local! {
    /// KaminIDE patch: the engines of the layouts made during the current
    /// frame (`release_frame_layouts`).
    static FRAME_LAYOUTS: RefCell<Vec<std::rc::Weak<RefCell<Option<TaffyLayoutEngine>>>>> =
        const { RefCell::new(Vec::new()) };
}

impl Default for RetainedLayout {
    fn default() -> Self {
        let engine = Rc::new(RefCell::new(Some(TaffyLayoutEngine::new_for_subtree())));
        FRAME_LAYOUTS.with(|layouts| layouts.borrow_mut().push(Rc::downgrade(&engine)));
        Self(engine)
    }
}

/// KaminIDE patch: drop the engine of every layout made during the frame
/// that is still alive when the frame ends. A retained layout is frame
/// scoped (see `RetainedLayout`), yet its owner can be reachable from the
/// engine itself: a measure function in its nodes captures state that holds
/// the layout (a prepared float child and the plans that keep it), a cycle
/// of `Rc`s that would keep the engine, its nodes and the elements behind
/// them for the life of the process. Dropping the engines at the frame
/// boundary ends every such cycle, as an arena reset does.
pub(super) fn release_frame_layouts() {
    release_layouts_since(0);
}

/// An isolated read owns only the engines registered after it entered.
/// Releasing those engines breaks callback cycles without touching a prepared frame.
pub(super) struct ReadLayouts(usize);

impl ReadLayouts {
    pub(super) fn enter() -> Self {
        Self(FRAME_LAYOUTS.with(|layouts| layouts.borrow().len()))
    }
}

impl Drop for ReadLayouts {
    fn drop(&mut self) {
        release_layouts_since(self.0);
    }
}

fn release_layouts_since(start: usize) {
    let layouts = FRAME_LAYOUTS.with(|layouts| layouts.borrow_mut().split_off(start));
    for layout in layouts {
        let Some(engine) = layout.upgrade() else {
            continue;
        };
        // Taken out first: dropping it runs the destructors of its measure
        // functions, which may drop other layouts.
        let taken = engine
            .try_borrow_mut()
            .ok()
            .and_then(|mut slot| slot.take());
        drop(taken);
    }
}
impl RetainedLayout {
    /// KaminIDE patch: the same layout owner.
    pub(super) fn same(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }

    pub(super) fn active() -> Self {
        Self(Rc::new(RefCell::new(None)))
    }
}

impl Window {
    /// Retain the arena owning the current traversal's layout IDs.
    /// Deferred prepaint and paint must reactivate it before using those IDs.
    pub fn retained_layout(&self) -> RetainedLayout {
        self.layout_owner.clone()
    }

    /// Сохраняет цепочку до выхода отложенного измерения из своего view.
    pub fn element_id_context(&self) -> ElementIdContext {
        ElementIdContext(Rc::from(self.element_id_stack.as_slice()))
    }

    /// Preserve inherited layout inputs before a measured callback leaves its ancestors.
    pub fn element_layout_context(&self) -> ElementLayoutContext {
        ElementLayoutContext {
            identity: self.element_id_context(),
            scope: self.measure_scope(),
        }
    }

    /// Construct a measured subtree with the inputs of its original ancestors.
    pub fn with_element_layout_context<R>(
        &mut self,
        context: &ElementLayoutContext,
        f: impl FnOnce(&mut Window) -> R,
    ) -> R {
        context.scope.enter(self, |window| {
            window.with_element_id_context(&context.identity, f)
        })
    }

    /// Входит в цепочку подготовленного поддерева без повтора paint-состояния.
    pub fn with_element_id_context<R>(
        &mut self,
        context: &ElementIdContext,
        f: impl FnOnce(&mut Window) -> R,
    ) -> R {
        let outer = std::mem::replace(
            &mut self.element_id_stack,
            context.0.iter().cloned().collect(),
        );
        self.with_restore(
            outer,
            |window, outer| std::mem::swap(&mut window.element_id_stack, outer),
            f,
        )
        .0
    }

    /// Query a registered subtree's intrinsic axis without replacing its final layout.
    pub fn measure_layout_size(
        &mut self,
        id: crate::LayoutId,
        available: crate::Size<crate::AvailableSpace>,
        axis: crate::Axis,
        cx: &mut crate::App,
    ) -> crate::Size<crate::Pixels> {
        let args = measure_args(available, axis);
        if let Some(index) = id.stub_index() {
            return self
                .solved_answer(index, crate::solved::Read::MeasureSize, args)
                .unwrap_or_default();
        }
        let mut engine = self
            .layout_engine
            .take()
            .expect("layout engine during measurement");
        let size = engine.measure_size(id, available, axis, self, cx);
        self.layout_engine = Some(engine);
        self.solved_keep(id, crate::solved::Read::MeasureSize, args, &size);
        size
    }

    /// KaminIDE patch: temporary independent layout for intrinsic queries.
    /// Use `with_retained_layout` when the element must survive until paint.
    pub fn with_nested_layout<R>(&mut self, f: impl FnOnce(&mut Window) -> R) -> R {
        self.with_retained_layout(&mut RetainedLayout::default(), f)
    }

    /// Activate a prepared subtree, restoring both engines even on unwind.
    /// Nested measurement may enter while the surrounding engine is absent.
    pub fn with_retained_layout<R>(
        &mut self,
        retained: &mut RetainedLayout,
        f: impl FnOnce(&mut Window) -> R,
    ) -> R {
        if Rc::ptr_eq(&retained.0, &self.layout_owner.0) {
            return f(self);
        }
        struct Restore<'a> {
            window: &'a mut Window,
            outer: RetainedLayout,
        }
        impl Drop for Restore<'_> {
            fn drop(&mut self) {
                *self.window.layout_owner.0.borrow_mut() = self.window.layout_engine.take();
                self.window.layout_engine = self.outer.0.borrow_mut().take();
                self.window.layout_owner = self.outer.clone();
            }
        }
        let outer = std::mem::replace(&mut self.layout_owner, retained.clone());
        *outer.0.borrow_mut() = self.layout_engine.take();
        self.layout_engine = retained.0.borrow_mut().take();
        let restore = Restore {
            window: self,
            outer,
        };
        f(restore.window)
    }
}

/// KaminIDE patch: the arguments of an intrinsic query, as the key of its
/// recorded answer (`crate::solved::Read::MeasureSize`).
fn measure_args(available: crate::Size<crate::AvailableSpace>, axis: crate::Axis) -> u64 {
    let space = |s: crate::AvailableSpace| -> u64 {
        match s {
            crate::AvailableSpace::Definite(v) => u64::from(v.0.to_bits()) << 2,
            crate::AvailableSpace::MinContent => 1,
            crate::AvailableSpace::MaxContent => 2,
        }
    };
    space(available.width).wrapping_mul(0x9e37_79b9_7f4a_7c15)
        ^ space(available.height).rotate_left(29)
        ^ (axis as u64)
}
