//! The applied clamp plan and its flow state survive the measuring frame.

use super::{Cached, ClampFlow, ClampPlan};
use gpui::{LeafOutputs, MeasuredBox, Pixels, Window};
use std::{any::Any, rc::Rc};

type Snapshot = (Pixels, Rc<ClampPlan>, MeasuredBox);
struct PlanOutputs(Cached);

pub(super) fn offer(plan: &Cached, flow: Option<&ClampFlow>, window: &Window) {
    if window.wants_leaf_outputs() {
        crate::layout::fragment::flow::FlowOutputs::new(
            flow.map(|flow| flow.node.clone()),
            Some(Rc::new(PlanOutputs(plan.clone()))),
        )
        .offer(window);
    }
}

impl LeafOutputs for PlanOutputs {
    fn outputs(&self) -> Option<Rc<dyn Any>> {
        self.0
            .borrow()
            .clone()
            .map(|plan| Rc::new(plan) as Rc<dyn Any>)
    }

    fn inherit(&self, outputs: &Rc<dyn Any>) {
        if let Some(plan) = outputs.downcast_ref::<Snapshot>() {
            let cached_plan: &std::cell::RefCell<Option<Snapshot>> = &self.0;
            *cached_plan.borrow_mut() = Some(plan.clone());
        }
    }

    fn matches(&self, outputs: &Rc<dyn Any>) -> bool {
        outputs
            .downcast_ref::<Snapshot>()
            .is_some_and(|plan| self.0.borrow().as_ref() == Some(plan))
    }

    fn heap_reporter(&self) -> gpui::OutputHeapReporter {
        |outputs, sink| {
            #[cfg(feature = "heap-report")]
            if let Some((_, plan, _)) = outputs.downcast_ref::<Snapshot>() {
                let mut ops = kamin_heap::Ops::with_sink(sink);
                ops.at("layout/solved/clamp-plan", |ops| {
                    ops.shallow(Rc::as_ptr(plan))
                        + ops.buffer(plan.nodes.as_ptr(), plan.nodes.capacity())
                        + ops.buffer(plan.sizes.as_ptr(), plan.sizes.capacity())
                });
            }
            #[cfg(not(feature = "heap-report"))]
            let _ = (outputs, sink);
        }
    }
}
