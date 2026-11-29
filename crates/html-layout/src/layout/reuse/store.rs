//! Записи блоков одного документа между кадрами (`Store`).

use super::stats::ReuseStats;
use super::{FlowKey, Record, far::FrameFar, narrow, replay::ReplayRecord};
use crate::dom::Element;
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

/// Записи блоков одного документа между кадрами; переживают `update`.
#[derive(Default)]
#[test_pub(fields)]
pub struct Store {
    /// Записи под ключом `last`: другой ключ их не принимает, поэтому смена
    /// ключа их сбрасывает, а не держит устаревшие стили.
    pub(super) records: RefCell<HashMap<u64, Rc<Record>>>,
    /// Records of blocks replayed with their layout subtree (`replay`), by node id.
    pub(super) replays: RefCell<HashMap<u64, Rc<ReplayRecord>>>,
    /// Records of box contents replayed at any depth (`content`), by container node.
    pub(super) contents: RefCell<HashMap<u64, Rc<super::content::ContentRecord>>>,
    /// Inputs shared by the keys of the content records (`KeyInputs`).
    pub(super) inputs: super::content::shared::KeyInputs,
    /// Paragraphs kept across frames (`paragraph`), by container and nodes.
    #[test_pub]
    pub(crate) paragraphs: super::paragraph::Records,
    /// Prepared child lists of block containers (`child_plan`), by container box.
    #[test_pub]
    pub(crate) child_plans: super::child_plan::ChildPlans,
    /// Plans of float band hosts (`band_plan`), by host node.
    #[test_pub]
    pub(crate) band_plans: super::band_plan::BandPlans,
    /// Records of far blocks laid out from their kept layout subtree (`far`), with the storage
    /// of the build that claims them; allocated while there are any, held by a running build.
    pub(super) far: Cell<Option<Box<FrameFar>>>,
    /// The last blocks whose far recording failed (near the screen, not
    /// quiet or reading an outside width; 0 is empty): they are not wrapped
    /// again while the flow key holds outside the widths, so a block on
    /// screen costs no far wrapper per frame. Two slots cover the single
    /// on-screen root block of a page; more near blocks just record again.
    pub(super) far_near: Cell<[u64; 2]>,
    /// Blocks whose replay failed the frame check (moved, new measurement): built until it changes.
    pub(super) banned: Cell<HashSet<u64>>,
    /// Blocks whose last replay recording read an outside width: records fit only it.
    pub(super) reads_widths: Cell<HashSet<u64>>,
    /// Blocks whose last skip wrap (`recorder::Making`) ended without a
    /// record: a build at a changed width wraps them for subtree replay too.
    pub(super) unrecorded: Cell<HashSet<u64>>,
    /// Ключ потока прошлой сборки: записи делаются, только пока он устоялся,
    /// иначе (ширина меняется каждый кадр) запись не окупается.
    pub(super) last: RefCell<Option<Rc<FlowKey>>>,
    /// Ключ кадра до `last`: повторная сборка того же кадра сравнивает с
    /// ним, как первая (`FlowReuse::again`).
    pub(super) prev: RefCell<Option<Rc<FlowKey>>>,
    /// Прошлая сборка потока была устоявшейся (ключ равен предыдущему).
    pub(super) settled: Cell<bool>,
    /// Первая сборка кадра нашла поток тёплым (`FlowCx::warm`): повторная
    /// сборка того же кадра берёт это, а не свой ответ.
    pub(super) warm: Cell<bool>,
    /// Blocks whose text wrapped: not recorded in a flow no wider (`narrow`).
    pub(super) narrow: narrow::Wraps,
    /// Блоки, отказанные `FlowReuse::validate`: пересборка кадра их собирает.
    pub(super) refused: Cell<HashSet<u64>>,
    /// Номер кадра prepaint документа (`draw`): диапазоны повтора записи
    /// годны только в кадре сразу после своего.
    pub(super) epoch: Cell<u64>,
    /// Наблюдение для тестов и стенда: записано, пропущено, кадров заново.
    pub stats: Cell<ReuseStats>,
    /// The document was patched since the last frame (`Document::commit`):
    /// the records are known to hold only by the next build's comparison.
    pub(super) patched: Cell<bool>,
    /// Consecutive restyles build affected blocks without recording them again.
    /// The first unchanged build settles the flow, and the next records blocks.
    pub(super) restyled: Cell<bool>,
    /// The blocks the last rebuild restyled, when it restyled no root box:
    /// only they are built without being recorded (`FlowCx::restyled`).
    pub(super) restyled_blocks: Cell<HashSet<u64>>,
    /// The document was rebuilt since the last frame (`rebase`).
    pub(super) rebased: Cell<bool>,
    /// The rebuild that stripped the last flow key's boxes
    /// (`FlowKey::strip_boxes`) found them different in paint-only values.
    pub(super) repainted_roots: Cell<bool>,
    pub(super) layer: super::layer::Kept,
}

impl Store {
    /// Generation of the document output. A discontinuity leaves a gap so a
    /// range in an older window frame can never follow the new generation.
    pub fn epoch(&self) -> u64 {
        self.epoch.get()
    }

    pub fn draw(&self, continued: bool) -> u64 {
        let epoch = self.epoch.get() + if continued { 1 } else { 2 };
        self.epoch.set(epoch);
        epoch
    }

    /// Кадр документа повторён целиком: диапазоны записей повтора блоков
    /// указывают в кадр до него и больше не годятся.
    /// Its layout pass requested no node either, so no kept layout subtree is left (`far`).
    pub fn forget_replays(&self) {
        self.replays.take();
        self.contents.take();
        self.far.take();
    }

    /// Запись блока `e`, если его поддерево то же, что при записи. Запись
    /// изменённого блока (`Document::update`) не подойдёт ему никогда, а держит
    /// прежнее поддерево (узлы, стили) всю сборку нового: она удаляется сразу,
    /// до сборки блока, а не в конце кадра.
    ///
    /// A block whose subtree differs only in paint-only style values
    /// (`Computed::same_layout`, Blink paint invalidation without layout) keeps
    /// its record for its layout: the answer is then `Damage::Paint`, and only
    /// the recorded layout leaf, not the recorded paint, holds.
    #[test_pub]
    pub(crate) fn same_tree(&self, e: &Element) -> Option<(Rc<Record>, Damage)> {
        let record = self.records.borrow().get(&e.node_id).cloned()?;
        let damage = match record.repaint.get() {
            true => Damage::Paint,
            false => Damage::None,
        };
        // Compared at the rebuild of the document (`rebase`).
        let source = &record.source;
        let verdict = match source.holds() {
            false => Some(true),
            true if source.same(e) => Some(true),
            // A repainted block stands only off screen (`FlowCx::placeholder`):
            // the layout compare of a near one, a walk of its whole subtree,
            // would only find a record its build cannot use.
            true => (record.far.get() && source.same_layout(e)).then_some(false),
        };
        if verdict == Some(true) {
            return Some((record, damage));
        }
        if verdict == Some(false) {
            // The caller keeps the layout under a record of this tree
            // (`FlowCx::placeholder`): the previous subtree goes now, not at
            // the end of the frame.
            let mut records = self.records.take();
            records.remove(&e.node_id);
            self.records.replace(records);
            return Some((record, Damage::Paint));
        }
        // Записи держат стили: карта меняется целиком, без `&mut` на них.
        let mut records = self.records.take();
        records.remove(&e.node_id);
        self.records.replace(records);
        None
    }

    /// The last flow key holds `html`/`body` boxes, for tests.
    #[cfg_attr(
        all(test, not(feature = "engine-test-support")),
        expect(dead_code, reason = "only the facade tests use it")
    )]
    #[cfg(any(test, feature = "engine-test-support"))]
    #[test_pub]
    pub(crate) fn key_holds_boxes(&self) -> Option<bool> {
        let last = self.last.borrow();
        last.as_ref().map(|key| key.body.is_some())
    }

    /// Build inputs of the kept records, for tests.
    #[cfg_attr(
        all(test, not(feature = "engine-test-support")),
        expect(dead_code, reason = "only the facade tests use it")
    )]
    #[cfg(any(test, feature = "engine-test-support"))]
    #[test_pub]
    pub(crate) fn recorded(&self) -> Vec<Element> {
        let records = self.records.borrow();
        let sources = records.values().filter_map(|r| r.source.element());
        sources.collect()
    }

    /// Ширина потока сменилась: годны только записи, чья раскладка от неё
    /// не зависит.
    pub(super) fn keep_width_independent(&self, key: &FlowKey) {
        // Записи держат стили: карта меняется целиком, без `&mut` на них.
        let mut records = self.records.take();
        records.retain(|_, r| r.fits_width(key));
        self.records.replace(records);
    }

    /// The flow key changed in more than its width: no record or wrap of
    /// the last key holds.
    pub(super) fn reset(&self) {
        self.records.take();
        self.narrow.reset();
    }

    /// The flow key changed outside its widths: no replay record holds.
    pub(super) fn reset_replays(&self) {
        self.replays.take();
        self.paragraphs.reset();
        self.child_plans.reset();
        self.band_plans.reset();
        self.far.take();
        self.far_near.take();
        self.banned.take();
        self.reads_widths.take();
    }

    pub(super) fn restyled_block(&self, node: u64) -> bool {
        let blocks = self.restyled_blocks.take();
        let found = blocks.contains(&node);
        self.restyled_blocks.set(blocks);
        found
    }

    pub(super) fn banned(&self, node: u64) -> bool {
        let banned = self.banned.take();
        let found = banned.contains(&node);
        self.banned.set(banned);
        found
    }

    /// The last far recording of block `node` failed (`far_near`).
    pub(super) fn far_near(&self, node: u64) -> bool {
        node != 0 && self.far_near.get().contains(&node)
    }

    pub(super) fn note_near(&self, node: u64) {
        let [a, b] = self.far_near.get();
        if node != 0 && a != node && b != node {
            self.far_near.set([node, a]);
        }
    }

    pub(super) fn forget_near(&self, node: u64) {
        let near = self.far_near.get().map(|n| if n == node { 0 } else { n });
        self.far_near.set(near);
    }

    pub(super) fn reads_widths(&self, node: u64) -> bool {
        let reads = self.reads_widths.take();
        let found = reads.contains(&node);
        self.reads_widths.set(reads);
        found
    }

    pub(super) fn refused(&self, node: u64) -> bool {
        let refused = self.refused.take();
        let found = refused.contains(&node);
        self.refused.set(refused);
        found
    }

    pub(super) fn unrecorded(&self, node: u64) -> bool {
        let unrecorded = self.unrecorded.take();
        let found = unrecorded.contains(&node);
        self.unrecorded.set(unrecorded);
        found
    }
}

/// What changed in a recorded block since its record (`Store::same_tree`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Damage {
    /// Nothing: the recorded layout and paint hold.
    None,
    /// Paint-only values: the recorded layout holds, its paint does not.
    Paint,
}
