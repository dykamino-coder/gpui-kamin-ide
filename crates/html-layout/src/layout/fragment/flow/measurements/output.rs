//! One fragment-output class for paragraphs, band hosts and clamp hosts.

mod state;
use super::{FlowMeasure, FlowNode};
use gpui::{LeafOutputs, OutputHeapReporter};
use std::{any::Any, rc::Rc};

/// The immutable side outputs of a fragment. A host may also supply its plan.
pub(crate) struct FlowOutputs {
    node: FlowNode,
}

#[derive(Clone)]
pub(super) struct HostPlan(Rc<dyn LeafOutputs>);

impl std::fmt::Debug for HostPlan {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("HostPlan")
    }
}

struct Fragment {
    flow: state::State,
    plan: Option<Rc<dyn Any>>,
    report: OutputHeapReporter,
}

impl FlowOutputs {
    pub(crate) fn text(output: &Rc<dyn Any>) -> Option<&super::super::TextOutput> {
        output.downcast_ref::<Fragment>()?.flow.text.as_ref()
    }
    #[track_caller]
    pub(crate) fn new(node: Option<FlowNode>, plan: Option<Rc<dyn LeafOutputs>>) -> Self {
        let mut node = node.unwrap_or_else(|| {
            FlowNode::new(
                Rc::new(FlowMeasure::default()),
                crate::layout::fragment::types::StackAxis::Horizontal,
            )
        });
        node.plan = plan.map(HostPlan);
        kamin_style::journal::layout_output_producer(
            Rc::as_ptr(&node.measurements) as usize,
            std::panic::Location::caller(),
        );
        Self { node }
    }

    pub(crate) fn offer(self, window: &gpui::Window) {
        if window.wants_leaf_outputs() {
            window.set_next_leaf_outputs(Rc::new(self));
        }
    }
}

impl LeafOutputs for FlowOutputs {
    fn publication_reporter(&self) -> fn(&Rc<dyn Any>, &'static str, u64) {
        |snapshot, event, identity| {
            if let Some(text) = Self::text(snapshot) {
                text.publication_event(event, identity);
            }
        }
    }
    fn publication_event(&self, event: &'static str, identity: u64) {
        kamin_style::journal::layout_output_event(
            0,
            Rc::as_ptr(&self.node.measurements) as usize,
            event,
            identity,
        );
        if let Some(text) = &self.node.text {
            text.borrow().publication_event(event, identity);
        }
    }
    fn outputs(&self) -> Option<Rc<dyn Any>> {
        Some(Rc::new(Fragment {
            flow: state::State::capture(&self.node),
            plan: self.node.plan.as_ref().and_then(|p| p.0.outputs()),
            report: self
                .node
                .plan
                .as_ref()
                .map_or(|_, _| {}, |p| p.0.heap_reporter()),
        }))
    }

    fn inherit(&self, outputs: &Rc<dyn Any>) {
        if let Some(fragment) = outputs.downcast_ref::<Fragment>() {
            fragment.flow.restore(&self.node);
            if let (Some(target), Some(plan)) = (&self.node.plan, &fragment.plan) {
                target.0.inherit(plan);
            }
        }
    }

    fn matches(&self, outputs: &Rc<dyn Any>) -> bool {
        outputs.downcast_ref::<Fragment>().is_some_and(|fragment| {
            fragment.flow.matches(&self.node)
                && match (&self.node.plan, &fragment.plan) {
                    (Some(target), Some(plan)) => target.0.matches(plan),
                    (Some(target), None) => target.0.outputs().is_none(),
                    (None, None) => true,
                    _ => false,
                }
        })
    }

    fn heap_reporter(&self) -> OutputHeapReporter {
        |outputs, sink| {
            if let Some(fragment) = outputs.downcast_ref::<Fragment>() {
                #[cfg(feature = "heap-report")]
                {
                    let mut ops = kamin_heap::Ops::with_sink(sink);
                    ops.at("layout/solved/flow", |ops| fragment.flow.heap(ops));
                }
                if let Some(plan) = &fragment.plan {
                    let value = &**plan;
                    let align = std::mem::align_of_val(value).max(align_of::<usize>());
                    let header = (2 * size_of::<usize>()).next_multiple_of(align);
                    sink(
                        "layout/solved/plans",
                        (value as *const dyn Any).cast::<u8>().wrapping_sub(header),
                        (header + std::mem::size_of_val(value)).next_multiple_of(align),
                    );
                    (fragment.report)(plan, sink);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::layout::fragment::flow::{FlowGeometry, FlowMeasure, LinePush};
    use crate::layout::fragment::token::fc::InlineState;
    use crate::layout::fragment::types::StackAxis;

    fn node() -> FlowNode {
        FlowNode::new(Rc::new(FlowMeasure::for_lines()), StackAxis::Horizontal)
    }

    #[test]
    fn output_detaches_growth_and_reconnects_it_to_the_new_flow() {
        let source = node();
        *source.growth.borrow_mut() = vec![3.0];
        source.geometry.borrow_mut().line_pushes.push(LinePush {
            at: 12.0,
            line: 0,
            growth: source.growth.clone(),
        });
        source.resume.resume_at(InlineState::default(), 8.0);
        let source_outputs = FlowOutputs::new(Some(source.clone()), None);
        let frozen = source_outputs.outputs().unwrap();
        assert!(source_outputs.matches(&frozen));
        *source.growth.borrow_mut() = vec![99.0];
        assert!(!source_outputs.matches(&frozen));
        let target = node();
        let target_outputs = FlowOutputs::new(Some(target.clone()), None);
        target_outputs.inherit(&frozen);
        assert!(target_outputs.matches(&frozen));
        let geometry = target.geometry.borrow();
        assert!(Rc::ptr_eq(&geometry.line_pushes[0].growth, &target.growth));
        assert!(geometry.line_pushes[0].grow(2.0));
        assert_eq!(*target.growth.borrow(), [5.0]);
        assert_eq!(*source.growth.borrow(), [99.0]);
        assert!(!target_outputs.matches(&frozen));
    }

    #[test]
    fn canonical_equality_rejects_omitted_flow_fields() {
        let source = node();
        *source.geometry.borrow_mut() = FlowGeometry::lines([10., 20.]);
        source.starts.borrow_mut().push((2, 4.));
        source.growth.borrow_mut().push(2.);
        source.resume.resume_at(InlineState::default(), 7.);
        let outputs = FlowOutputs::new(Some(source.clone()), None);
        let frozen = outputs.outputs().unwrap();
        assert!(outputs.matches(&frozen));
        source.geometry.borrow_mut().cuts.clear();
        assert!(
            !outputs.matches(&frozen),
            "omitted geometry must refuse publication"
        );
        outputs.inherit(&frozen);
        source.starts.borrow_mut().clear();
        assert!(
            !outputs.matches(&frozen),
            "omitted starts must refuse publication"
        );
        outputs.inherit(&frozen);
        source.growth.borrow_mut().clear();
        assert!(
            !outputs.matches(&frozen),
            "omitted growth must refuse publication"
        );
        outputs.inherit(&frozen);
        source.resume.reset();
        assert!(
            !outputs.matches(&frozen),
            "omitted resume must refuse publication"
        );
    }
}
