//! Обёртка `LayoutTap`, запоминающая узел раскладки ребёнка для ТОЧНОГО,
//! не округлённого к точке устройства, размера атома (`Window::layout_exact`).
//! Базовую линию атома ряд-обёртка берёт из его собственной раскладки
//! (`atoms::row_geometry`), отдельный щуп ей не нужен.

use crate::hooks::Wrap;
use gpui::{AnyElement, App, LayoutId, Window};

/// Обёртка, запоминающая узел раскладки своего ребёнка: по нему берётся
/// ТОЧНЫЙ размер атома (`Window::layout_exact`) — округлённый к точке
/// устройства прибавлял до 0.4px на атом, и ряд атомов ровно в ширину строки
/// в неё уже не влезал (`c542-letter-sp-001-ref`, `c5505-mrgn-000`).
pub(crate) struct LayoutTap {
    pub(crate) child: AnyElement,
    pub(crate) slot: std::rc::Rc<std::cell::Cell<Option<LayoutId>>>,
}

impl Wrap for LayoutTap {
    /// Transparent for the paint queue: an atom with a stack level is a job
    /// of the stacking context around its paragraph.
    fn paint_boundary(&self) -> bool {
        false
    }

    fn paint_metadata(&self) -> Option<&dyn std::any::Any> {
        self.child.paint_metadata()
    }

    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> LayoutId {
        let id = self.child.request_layout(window, cx);
        self.slot.set(Some(id));
        id
    }
}
