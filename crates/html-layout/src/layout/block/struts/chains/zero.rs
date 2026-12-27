//! Применение поглощённых полей одним обходом общих префиксов путей.

use super::super::{Strut, adjoin, solve};
use super::pins::pin_inherited_margins;
use crate::dom::Node;
use crate::style::values::value::Len;
use std::collections::BTreeMap;

#[derive(Default)]
struct Branch {
    next: BTreeMap<usize, usize>,
    deep: Option<bool>,
    end: Strut,
}

/// Арена путей: спуск добавляет ребро, не копирует весь путь до корня.
pub(crate) struct ZeroPaths(Vec<Branch>);
impl Default for ZeroPaths {
    fn default() -> Self {
        Self(vec![Branch::default()])
    }
}
impl ZeroPaths {
    pub(crate) fn is_empty(&self) -> bool {
        self.0.len() == 1
    }
    pub(crate) fn add_end(&mut self, parent: usize, index: usize, deep: bool, end: Strut) -> usize {
        let next = self.add(parent, index, deep);
        self.0[next].end = end;
        next
    }

    /// Even when min-height absorbs the margin, it still separates following
    /// floats and static-position probes from the preceding block.
    pub(crate) fn consume_bottom(
        mut self,
        children: &mut [Node],
        vcx: crate::layout::block::margins::MarginCx<'_>,
    ) {
        self.retain_source_positions(children);
        zero_paths(children, &self, false, vcx);
    }

    fn retain_source_positions(&mut self, children: &mut [Node]) {
        for index in (0..self.0.len()).rev() {
            let branch = &self.0[index];
            self.0[index].end = branch
                .next
                .values()
                .fold(branch.end, |s, &n| adjoin(s, self.0[n].end));
        }
        if self.0[0].end == (0., 0.) {
            return;
        }
        let mut pending = vec![(children, Some(0usize), (0., 0.))];
        while let Some((children, branch, mut preceding)) = pending.pop() {
            for (index, node) in children.iter_mut().enumerate() {
                let Node::Element(e) = node else { continue };
                if let Some(&next) = branch.and_then(|b| self.0[b].next.get(&index)) {
                    preceding = adjoin(preceding, self.0[next].end);
                    if !self.0[next].next.is_empty() {
                        pending.push((&mut e.children, Some(next), (0., 0.)));
                    }
                } else if crate::style::flow::out_of_flow(&e.style.used()) {
                    e.marks.lifted_margin += solve(preceding);
                } else if solve(preceding) != 0. && crate::layout::box_kind::inline_level_box(e) {
                    // The end scan already proved these inline siblings phantom.
                    // Walk their contents once, stopping at out-of-flow roots.
                    pending.push((&mut e.children, None, preceding));
                }
            }
        }
    }

    pub(crate) fn add(&mut self, parent: usize, index: usize, deep: bool) -> usize {
        let next = self.0.len();
        self.0.push(Branch {
            deep: Some(deep),
            ..Default::default()
        });
        assert!(self.0[parent].next.insert(index, next).is_none());
        next
    }
}

pub(crate) fn zero_paths(
    children: &mut [Node],
    paths: &ZeroPaths,
    top: bool,
    vcx: crate::layout::block::margins::MarginCx<'_>,
) {
    // Повторное схлопывание уже обнулённой цепочки не должно отделять
    // все её списки COW и копировать стили каждого потомка заново.
    if !needs_write(children, paths, top) {
        return;
    }
    let mut pending = vec![(children, 0)];
    while let Some((children, branch)) = pending.pop() {
        for (index, node) in children.iter_mut().enumerate() {
            let Some(&next) = paths.0[branch].next.get(&index) else {
                continue;
            };
            let Node::Element(child) = node else { continue };
            if let Some(deep) = paths.0[next].deep {
                pin_inherited_margins(child, top || deep, !top || deep, vcx);
                if top || deep {
                    child.style.used_mut().reset_box_layout.margin.top = Some(Len::Px(0.0));
                }
                if !top || deep {
                    child.style.used_mut().reset_box_layout.margin.bottom = Some(Len::Px(0.0));
                }
            }
            if !paths.0[next].next.is_empty() {
                pending.push((&mut child.children, next));
            }
        }
    }
}

fn needs_write(children: &[Node], paths: &ZeroPaths, top: bool) -> bool {
    let mut pending = vec![(children, 0)];
    while let Some((children, branch)) = pending.pop() {
        for (&index, &next) in &paths.0[branch].next {
            let Node::Element(child) = &children[index] else {
                continue;
            };
            if let Some(deep) = paths.0[next].deep {
                let style = child.style.used();
                if (top || deep) && style.reset_box_layout.margin.top != Some(Len::Px(0.0))
                    || (!top || deep) && style.reset_box_layout.margin.bottom != Some(Len::Px(0.0))
                {
                    return true;
                }
                // Наследующие дети ещё могут требовать закрепления, даже
                // когда собственное поле уже равно нулю.
                if child.children.iter().any(|node| {
                    let Node::Element(e) = node else { return false };
                    [(0, top || deep), (2, !top || deep)]
                        .into_iter()
                        .any(|(side, wanted)| {
                            wanted
                                && e.style.cascaded().reset_cascade.inherit_longhands.contains(
                                    crate::style::css::LonghandId::physical(
                                        crate::style::css::BoxGroup::Margin,
                                        side,
                                    ),
                                )
                        })
                }) {
                    return true;
                }
            }
            pending.push((&child.children, next));
        }
    }
    false
}
