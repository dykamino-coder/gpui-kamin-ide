//! Containing blocks и якоря: входы positioned layout и проб OOF текущего кадра.

use crate::layout::positioned::containing_block::Positioning;
use std::rc::Rc;

#[derive(Clone, Default)]
pub struct PositioningContext {
    /// Запись исходного прохода; результат замораживается до вставки разрывов.
    pub geometry_record:
        Option<Rc<crate::layout::positioned::containing_block::metrics::record::Recorder>>,
    pub geometry: Option<Rc<crate::layout::positioned::containing_block::metrics::Snapshot>>,
    /// Исходные OOF-источники рядов многоколоночника между спаннерами, по ряду
    /// (css-multicol-1 §6.1: каждый ряд — свой набор колонок); первое — хост.
    #[allow(clippy::type_complexity)]
    pub row_geometry: Option<(
        u64,
        Rc<[Option<Rc<crate::layout::positioned::containing_block::metrics::Snapshot>>]>,
    )>,
    /// Legacy normal-flow copies under a native source: these absolute/fixed
    /// roots replay their own continuation records instead of painting themselves.
    pub continuation_slots: Option<Rc<[u64]>>,
    /// Containing-block layers of the current build pass (`Positioning`):
    /// a new document (`render`, a nested document) starts its own.
    pub state: Rc<Positioning>,
    /// Идентичности отложенного поддерева сохраняют порядок исходного дерева.
    pub oof_identities:
        Option<Rc<crate::layout::positioned::anchor::identities::Identities>>,
    /// Входы размера корня OOF из геометрии текущего кадра.
    pub oof_sizes: Option<(u64, crate::layout::positioned::anchor::resolve::SizeInputs)>,
    /// Computed-вариант только корня текущей пробы; не межкадровое состояние.
    pub oof_computed: Option<(u64, crate::style::computed::ElementStyle)>,
    /// Проба position-try: только корень публикует свой layout id, без prepaint.
    pub oof_trial: Option<(u64, Rc<crate::layout::positioned::anchor::trials::Probe>)>,
    /// Line-box hand-off for the static-position probe of the inline atom
    /// being built (`LineBoxSlot`); `None` outside such an atom.
    pub line_box: Option<crate::layout::positioned::containing_block::LineBoxSlot>,
    /// Offer of a positioned inline ancestor as the containing block of the
    /// inline atom being built (`InlineCbOffer`).
    pub inline_cb: Option<std::rc::Rc<crate::text::inline::InlineCbOffer>>,
}

impl PositioningContext {
    /// Copies of a fragmentation host under its native source replay their
    /// absolute/fixed roots (`paint::continuation`) for the whole subtree.
    pub(crate) fn continue_in_slots(&mut self, roots: Option<Rc<[u64]>>) {
        if roots.is_some() {
            self.continuation_slots = roots;
        }
    }
}
