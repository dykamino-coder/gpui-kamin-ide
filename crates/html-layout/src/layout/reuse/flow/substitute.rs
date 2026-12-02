//! Заместитель блочного ребёнка корневого потока по его записи.

use super::super::placeholder::{Placeholder, Slot};
use super::{Counters, FlowCx};
use crate::dom::Element;
use crate::hooks::IntoHooked;
use crate::layout::options::RenderOpts;
use gpui::AnyElement;
use std::rc::Rc;

impl FlowCx {
    /// Заместитель ребёнка `e`, если его запись (блока, бывшего далеко от
    /// экрана) подходит.
    /// `edge` — первый или последний элемент потока: его базовые линии может
    /// читать контейнер, такой ребёнок всегда собирается.
    pub fn placeholder(&self, e: &Element, edge: bool, opts: &RenderOpts) -> Option<AnyElement> {
        let stand_in = self.stand_in(e, edge, opts);
        self.declined.set(stand_in.as_ref().err().copied());
        stand_in.ok()
    }

    /// The stand-in of `placeholder`, or why there is none (`BUILT`).
    fn stand_in(&self, e: &Element, edge: bool, opts: &RenderOpts) -> Result<AnyElement, usize> {
        let why = |name| super::super::stats::index_of(&super::super::stats::BUILT, name);
        match () {
            _ if !self.records || !self.reuse.allow || e.node_id == 0 => {
                return Err(why("built_off"));
            }
            _ if edge && !self.edges => return Err(why("built_edge")),
            _ if self.floats.get() => return Err(why("built_floats")),
            _ if self.reuse.store.refused(e.node_id) => return Err(why("built_refused")),
            _ => {}
        }
        let Some((record, damage)) = self.reuse.store.same_tree(e) else {
            return Err(match self.reuse.store.unrecorded(e.node_id) {
                true => why("built_unrecorded"),
                false => why("built_no_record"),
            });
        };
        let width = || {
            self.resized && record.fits_width(&self.key) && record.key.same_except_width(&self.key)
        };
        let same = record.key.same(&self.key);
        // Растянутый блок при другой ширине — та же раскладка в коробке
        // другой ширины: лист по потоку, краска записи не годна.
        let stretched = !same && record.stretch.get();
        // Блок с другими значениями краски: раскладка записи годна, краска нет.
        let repaint = damage == super::super::Damage::Paint;
        // Ближний блок без свежего повтора почти наверняка попадёт на экран,
        // а отказ заместителя на экране собирает кадр второй раз. Растянутый
        // и перекрашенный блоки не повторяются, поэтому заменяется только
        // далёкий. Блок, уже отказанный на экране при этом ключе
        // (`Store::banned`), замещается только далёким: повтор на месте его
        // снова сдвинул бы.
        let paintable = record.far.get()
            || (!stretched
                && !repaint
                && !self.reuse.store.banned(e.node_id)
                && record.current(&self.reuse));
        if !(same || width()) {
            return Err(why("built_key"));
        }
        if !paintable {
            return Err(why("built_near"));
        }
        let end = record
            .end_at(Counters::read(&opts.cx), same && !repaint)
            .ok_or(why("built_counters"))?;
        // The block's paint changed here: its record now compares with this
        // tree and holds no recorded paint, so it keeps neither the previous
        // tree nor its stale output alive (`Record::moved_to`).
        // A record compared at a rebuild takes this build's block as its
        // source for the next builds.
        let record = match !record.source.holds() || repaint && !record.repaint.get() {
            true => Rc::new(record.moved_to(self.reuse.shells.source(e), repaint)),
            false => record,
        };
        end.write(&opts.cx);
        let mut next = self.reuse.next.take();
        next.insert(e.node_id, record.clone());
        self.reuse.next.replace(next);
        let slot = Rc::new(Slot::new(record, stretched, repaint));
        super::super::push(&self.reuse.placeholders, slot.clone());
        Ok(Placeholder::new(slot).hooked())
    }
}
