//! Immutable flow geometry with addresses of its mutable line-growth inputs.

use super::{FlowMeasure, ParagraphGrowth};
use crate::layout::fragment::flow::{FlowGeometry, LinePush};
use std::{cell::RefCell, rc::Rc};

#[cfg(test)]
mod tests;

#[derive(Clone, Debug, PartialEq)]
struct Growth {
    path: Vec<usize>,
    ordinal: usize,
    values: Vec<f32>,
}

pub(crate) struct FrozenGeometry {
    geometry: FlowGeometry,
    bindings: Vec<Option<Growth>>,
}

fn address(flow: &FlowMeasure, target: &ParagraphGrowth) -> Option<Growth> {
    for (ordinal, growth) in flow.paragraphs.borrow().iter().enumerate() {
        if Rc::ptr_eq(growth, target) {
            return Some(Growth {
                path: Vec::new(),
                ordinal,
                values: growth.borrow().clone(),
            });
        }
    }
    for (&key, child) in flow.contexts.borrow().iter() {
        if let Some(mut found) = address(child, target) {
            found.path.insert(0, key);
            return Some(found);
        }
    }
    None
}

fn pushes(geometry: &mut FlowGeometry) -> impl Iterator<Item = &mut LinePush> {
    geometry
        .line_pushes
        .iter_mut()
        .chain(geometry.float_leads.iter_mut().map(|(_, p)| p))
}

impl FrozenGeometry {
    pub(crate) fn capture(geometry: &FlowGeometry, flow: Option<&FlowMeasure>) -> Self {
        let mut geometry = geometry.clone();
        let bindings = pushes(&mut geometry)
            .map(|push| {
                let binding = flow.and_then(|flow| address(flow, &push.growth));
                let values = push.growth.borrow().clone();
                push.growth = Rc::new(RefCell::new(values));
                binding
            })
            .collect();
        Self { geometry, bindings }
    }

    pub(crate) fn restore(&self, flow: Option<&FlowMeasure>) -> FlowGeometry {
        let mut geometry = self.geometry.clone();
        for (push, binding) in pushes(&mut geometry).zip(&self.bindings) {
            let target = binding.as_ref().zip(flow).map(|(binding, flow)| {
                let child = flow.context_path(&binding.path);
                let resolved_flow: &FlowMeasure = child.as_deref().unwrap_or(flow);
                let mut paragraphs = resolved_flow.paragraphs.borrow_mut();
                let count = paragraphs.len().max(binding.ordinal + 1);
                paragraphs.resize_with(count, Rc::default);
                let paragraph_growth: std::rc::Rc<std::cell::RefCell<Vec<f32>>> =
                    paragraphs[binding.ordinal].clone();
                *paragraph_growth.borrow_mut() = binding.values.clone();
                paragraph_growth
            });
            push.growth =
                target.unwrap_or_else(|| Rc::new(RefCell::new(push.growth.borrow().clone())));
        }
        geometry
    }

    pub(crate) fn matches(&self, geometry: &FlowGeometry, flow: Option<&FlowMeasure>) -> bool {
        let other = Self::capture(geometry, flow);
        self.bindings.iter().all(Option::is_some)
            && self.bindings == other.bindings
            && self.geometry.same_values(geometry)
    }

    #[cfg(feature = "heap-report")]
    pub(crate) fn heap(&self, ops: &mut kamin_heap::Ops<'_>) -> usize {
        use kamin_heap::HeapSize;
        self.geometry.heap_size(ops)
            + ops.buffer(self.bindings.as_ptr(), self.bindings.capacity())
            + self
                .bindings
                .iter()
                .flatten()
                .map(|g| {
                    ops.buffer(g.path.as_ptr(), g.path.capacity())
                        + ops.buffer(g.values.as_ptr(), g.values.capacity())
                })
                .sum::<usize>()
    }
}
