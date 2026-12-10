//! Ограниченный кэш планов по точной ширине для layout и prepaint.

use super::{Plan, publication::PublishedPlan};
use crate::layout::fragment::flow::{FlowMeasure, FlowNode};
use crate::layout::reuse::band_plan::KeptBand;
use std::cell::Cell;
use std::rc::Rc;

const CAPACITY: usize = 4;

#[derive(Default)]
#[test_pub]
pub(super) struct Plans {
    slots: [Cell<Option<Rc<Plan>>>; CAPACITY],
    next: Cell<usize>,
    /// The plans of earlier frames (`reuse::band_plan`).
    keep: Option<KeptBand>,
}

impl Plans {
    /// Plans seeded with the kept ones of earlier frames; new ones are kept.
    pub(super) fn kept(keep: KeptBand) -> Self {
        let plans = Self::default();
        for plan in keep.plans() {
            if let Ok(plan) = plan.downcast::<Plan>() {
                crate::work::add!(BandPlansReused, 1);
                plans.put(plan);
            }
        }
        Self {
            keep: Some(keep),
            ..plans
        }
    }

    pub(super) fn keeper(&self) -> Option<&KeptBand> {
        self.keep.as_ref()
    }

    pub(super) fn begin(&self) -> Option<usize> {
        self.keep.as_ref().map(KeptBand::mark)
    }

    /// `insert`, and keep a copy without this frame's elements for later
    /// frames when the plan began at `begun` (`begin`).
    pub(super) fn insert_made(&self, plan: Plan, begun: Option<usize>) -> Rc<Plan> {
        if let (Some(keep), Some(at)) = (&self.keep, begun) {
            keep.keep(plan.width, Rc::new(plan.detached()), at);
        }
        self.insert(plan)
    }

    #[test_pub]
    pub(super) fn get(&self, width: f32) -> Option<Rc<Plan>> {
        for slot in &self.slots {
            let plan = slot.take();
            let found = plan.as_ref().filter(|p| p.width == width).cloned();
            // Между take и set нет вызова пользовательского кода.
            slot.set(plan);
            if found.is_some() {
                return found;
            }
        }
        None
    }

    pub(super) fn insert(&self, plan: Plan) -> Rc<Plan> {
        if let Some(cached) = self.get(plan.width) {
            return cached;
        }
        let plan = Rc::new(plan);
        self.put(plan.clone());
        plan
    }

    fn detached(&self, flow: Option<&FlowMeasure>) -> Vec<Rc<PublishedPlan>> {
        let mut out = Vec::new();
        for slot in &self.slots {
            let plan = slot.take();
            if let Some(plan) = &plan {
                out.push(Rc::new(PublishedPlan::capture(plan, flow)));
            }
            slot.set(plan);
        }
        out
    }

    fn len(&self) -> usize {
        self.slots
            .iter()
            .filter(|slot| {
                let plan = slot.take();
                let present = plan.is_some();
                slot.set(plan);
                present
            })
            .count()
    }

    fn put(&self, plan: Rc<Plan>) {
        // FIFO ограничивает удержание больших подготовленных деревьев независимо
        // от числа запросов ширины. Вытесненный план живёт у текущего потребителя.
        let next = self.next.get();
        self.slots[next].set(Some(plan));
        self.next.set((next + 1) % CAPACITY);
    }
}

/// The plans a band host's measures made, as the outputs of its measured
/// leaf in a solved-layout mode (`gpui::LeafOutputs`): a served frame runs
/// no measure, and its prepaint builds the kids from the recorded plan.
pub(super) struct PlanOutputs(
    Rc<Plans>,
    Rc<std::cell::RefCell<crate::text::clamp::MeasuredClamp>>,
    Option<FlowNode>,
);

pub(super) struct PublishedPlans {
    pub(super) plans: Vec<Rc<PublishedPlan>>,
    pub(super) clamp: crate::text::clamp::MeasuredClamp,
}

impl PlanOutputs {
    pub(super) fn offer(
        plans: &Rc<Plans>,
        flow: Option<crate::layout::fragment::flow::FlowNode>,
        measured: Rc<std::cell::RefCell<crate::text::clamp::MeasuredClamp>>,
        window: &gpui::Window,
    ) {
        if window.wants_leaf_outputs() {
            crate::layout::fragment::flow::FlowOutputs::new(
                flow.clone(),
                Some(Rc::new(Self(plans.clone(), measured, flow))),
            )
            .offer(window);
        }
    }
}

impl gpui::LeafOutputs for PlanOutputs {
    fn matches(&self, outputs: &Rc<dyn std::any::Any>) -> bool {
        outputs
            .downcast_ref::<PublishedPlans>()
            .is_some_and(|snapshot| {
                *self.1.borrow() == snapshot.clamp
                    && self.0.len() == snapshot.plans.len()
                    && snapshot.plans.iter().all(|plan| {
                        self.0.get(plan.plan.width).is_some_and(|live| {
                            plan.matches(&live, self.2.as_ref().map(|n| &*n.measurements))
                        })
                    })
            })
    }

    #[cfg(feature = "heap-report")]
    fn heap_reporter(&self) -> gpui::OutputHeapReporter {
        super::heap::report
    }

    fn outputs(&self) -> Option<Rc<dyn std::any::Any>> {
        let plans = self.0.detached(self.2.as_ref().map(|n| &*n.measurements));
        Some(Rc::new(PublishedPlans {
            plans,
            clamp: self.1.borrow().clone(),
        }))
    }

    fn inherit(&self, outputs: &Rc<dyn std::any::Any>) {
        if let Some(snapshot) = outputs.downcast_ref::<PublishedPlans>() {
            let clamp: &std::cell::RefCell<crate::text::clamp::MeasuredClamp> = &self.1;
            *clamp.borrow_mut() = snapshot.clamp.clone();
            for plan in &snapshot.plans {
                if self.0.get(plan.plan.width).is_none() {
                    self.0
                        .put(plan.restore(self.2.as_ref().map(|n| &*n.measurements)));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alternate_widths_keep_the_original_plan_and_fractional_edges() {
        let cache = Plans::default();
        let first = cache.insert(Plan {
            width: 100.0,
            height: 12.0,
            ..Default::default()
        });
        cache.insert(Plan {
            width: 200.0,
            height: 6.0,
            ..Default::default()
        });
        assert!(Rc::ptr_eq(&first, &cache.get(100.0).unwrap()));
        assert_eq!(cache.get(200.0).unwrap().height, 6.0);
        assert!(cache.get(100.000_01).is_none());
    }

    #[test]
    fn publishing_a_width_twice_preserves_the_prepared_plan() {
        let cache = Rc::new(Plans::default());
        let prepaint = cache.clone();
        let first = cache.insert(Plan {
            width: 100.,
            height: 12.,
            ..Default::default()
        });
        let duplicate = prepaint.insert(Plan {
            width: 100.,
            height: 99.,
            ..Default::default()
        });
        assert!(Rc::ptr_eq(&first, &duplicate));
        assert_eq!(prepaint.get(100.).unwrap().height, 12.);
    }

    #[test]
    fn distinct_widths_evict_old_entries_without_invalidating_a_live_plan() {
        let cache = Plans::default();
        let live = cache.insert(Plan {
            width: 0.,
            height: 12.,
            ..Default::default()
        });
        let old = Rc::downgrade(&cache.insert(Plan {
            width: 1.,
            ..Default::default()
        }));
        for width in 2..100 {
            cache.insert(Plan {
                width: width as f32,
                ..Default::default()
            });
        }
        assert!(cache.get(0.).is_none());
        assert!(old.upgrade().is_none());
        assert_eq!(live.height, 12.);
        assert_eq!(Rc::strong_count(&live), 1);
        let retained = (0..100).filter(|w| cache.get(*w as f32).is_some()).count();
        assert_eq!(retained, CAPACITY);
        for width in (100 - CAPACITY)..100 {
            assert!(cache.get(width as f32).is_some());
        }
    }
}
