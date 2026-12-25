//! Canonical plan outputs, excluding frame-owned prepared elements and derived caches.

use super::{Plan, Slot};

impl Plan {
    pub(super) fn same_output(&self, other: &Self) -> bool {
        fn slots(a: &[Slot], b: &[Slot]) -> bool {
            a.len() == b.len()
                && a.iter().zip(b).all(|(a, b)| {
                    a.clamp == b.clamp
                        && a.geometry.same_values(&b.geometry)
                        && a.overflow == b.overflow
                        && a.x == b.x
                        && a.y == b.y
                        && a.avail == b.avail
                        && a.shapes == b.shapes
                        && a.float_margins == b.float_margins
                        && a.h == b.h
                        && a.b == b.b
                        && a.i == b.i
                        && slots(&a.kids, &b.kids)
                })
        }
        self.width == other.width && self.height == other.height && slots(&self.slots, &other.slots)
    }
}

use crate::layout::fragment::flow::{FlowMeasure, FrozenGeometry};
use std::rc::Rc;

pub(super) struct PublishedPlan {
    pub(super) plan: Plan,
    pub(super) geometries: Vec<FrozenGeometry>,
}

impl PublishedPlan {
    pub(super) fn capture(plan: &Plan, flow: Option<&FlowMeasure>) -> Self {
        fn take(slots: &mut [Slot], flow: Option<&FlowMeasure>, out: &mut Vec<FrozenGeometry>) {
            for slot in slots {
                out.push(FrozenGeometry::capture(&slot.geometry, flow));
                slot.geometry = Default::default();
                take(&mut slot.kids, flow, out);
            }
        }
        let mut plan = plan.detached();
        let mut geometries = Vec::new();
        take(&mut plan.slots, flow, &mut geometries);
        Self { plan, geometries }
    }

    pub(super) fn restore(&self, flow: Option<&FlowMeasure>) -> Rc<Plan> {
        fn put<'a>(
            slots: &mut [Slot],
            flow: Option<&FlowMeasure>,
            items: &mut impl Iterator<Item = &'a FrozenGeometry>,
        ) {
            for slot in slots {
                slot.geometry = items
                    .next()
                    .expect("one geometry per plan slot")
                    .restore(flow);
                put(&mut slot.kids, flow, items);
            }
        }
        let mut plan = self.plan.detached();
        put(&mut plan.slots, flow, &mut self.geometries.iter());
        Rc::new(plan)
    }

    pub(super) fn matches(&self, live: &Plan, flow: Option<&FlowMeasure>) -> bool {
        fn geometries<'a>(
            slots: &[Slot],
            flow: Option<&FlowMeasure>,
            items: &mut impl Iterator<Item = &'a FrozenGeometry>,
        ) -> bool {
            slots.iter().all(|slot| {
                items
                    .next()
                    .is_some_and(|g| g.matches(&slot.geometry, flow))
                    && geometries(&slot.kids, flow, items)
            })
        }
        let restored = self.restore(None);
        live.same_output(&restored) && geometries(&live.slots, flow, &mut self.geometries.iter())
    }
}
