//! Копии ребёнка у фрагмента плана — какая копия рисует фрагмент и какие
//! копии шапки/подвала таблицы стоят у него и где; общее для стопки колонок
//! и стопки страниц.

use super::{Frag, Repeat};
use crate::tolerance::COORD_EPS;
use gpui::AnyElement;

/// Копия ребёнка для фрагмента с номером копии `copy`: нулевая — сам
/// элемент, остальные — запасные копии (`StackChild::frags`,
/// `PageKid::frags`); `None` — копий не хватило (остаток за кадром).
pub(crate) fn frag_copy<'a>(
    el: &'a mut AnyElement,
    frags: &'a mut [AnyElement],
    copy: usize,
) -> Option<&'a mut AnyElement> {
    match copy {
        0 => Some(el),
        n => frags.get_mut(n - 1),
    }
}

impl Repeat {
    /// Копии полос фрагмента `f` для раскладки: копия и её сдвиг от верха
    /// содержимого фрагмента (`f.y`). Шапка — у продолжения (`f.copy ≥ 1`),
    /// поднята так, что её полоса встаёт над содержимым; подвал — у
    /// непоследнего фрагмента, на своём месте (`Repeat::foot_top`).
    pub(crate) fn place_bands(&mut self, f: &Frag, mut place: impl FnMut(&mut AnyElement, f32)) {
        for (el, offset) in self.placement_bands(f) {
            place(el, offset);
        }
    }

    /// Disjoint repeated copies and their offsets, in prepaint order.
    pub(crate) fn placement_bands(
        &mut self,
        f: &Frag,
    ) -> impl Iterator<Item = (&mut AnyElement, f32)> {
        let foot_offset = self
            .foot_top(f)
            .zip(self.foot)
            .map(|(top, (src, _))| top - src);
        let head = self
            .head
            .filter(|_| f.head > COORD_EPS && f.copy > 0)
            .and_then(|(src, _)| {
                self.head_els
                    .get_mut(f.copy - 1)
                    .map(|el| (el, -f.head - src))
            });
        let foot =
            foot_offset.and_then(|offset| self.foot_els.get_mut(f.copy).map(|el| (el, offset)));
        head.into_iter().chain(foot)
    }

    /// Копии полос фрагмента `f` для отрисовки: копия и видимая полоса
    /// `(верх, высота)` от верха содержимого фрагмента — по ней режет маска.
    pub(crate) fn paint_bands(
        &mut self,
        f: &Frag,
        mut paint: impl FnMut(&mut AnyElement, f32, f32),
    ) {
        if f.head > COORD_EPS
            && f.copy > 0
            && let Some(el) = self.head_els.get_mut(f.copy - 1)
        {
            paint(el, -f.head, f.head);
        }
        if let Some(top) = self.foot_top(f)
            && let Some((_, bh)) = self.foot
            && let Some(el) = self.foot_els.get_mut(f.copy)
        {
            paint(el, top, bh);
        }
    }
}

#[cfg(test)]
mod tests;
