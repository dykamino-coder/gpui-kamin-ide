//! Probe transport is discarded at handoff, without changing legacy frame records.

use super::*;
use crate::solved::{identity, SolvedLayout};

struct ProbeLeaf;

impl LeafOutputs for ProbeLeaf {
    fn outputs(&self) -> Option<Rc<dyn Any>> { Some(Rc::new(7u32)) }
    fn inherit(&self, _: &Rc<dyn Any>) {}
}

#[test]
fn intrinsic_probes_do_not_accumulate_record_transport() {
    let layout = SolvedLayout::document();
    let names = layout.0.borrow().names.clone().unwrap();
    let _frame = identity::begin_document(names);
    let mut session = Session::new(SolvedMode::Record(layout.clone()));
    for index in 0..1000 {
        let _measure = identity::enter_measure();
        let identity = identity::request();
        let id = LayoutId::stub(index);
        session.next_outputs = Some(Rc::new(ProbeLeaf));
        session.note(1, id, identity, true);
        session.solved(1, id, SolvedNode::default());
        session.keep_answer((identity, 1), Read::Memo, 0, Box::new(7u32));
    }
    assert!(session.ids.is_empty(), "probe nodes outlive their measurements");
    assert!(session.leaves.is_empty(), "probe leaves outlive their measurements");
    assert!(session.next_outputs.is_none());
    session.end_frame();
    assert_eq!((layout.nodes(), layout.answers(), layout.outputs()), (0, 0, 0));
}

#[test]
#[should_panic(expected = "physical output transport cannot serve replay")]
fn physical_output_transport_refuses_replay() {
    Session::new(SolvedMode::Serve(SolvedLayout::physical_outputs()));
}
