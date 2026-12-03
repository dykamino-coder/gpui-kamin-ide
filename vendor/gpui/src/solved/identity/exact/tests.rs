//! Exact identities survive culling, probes and rebuilding one accepted fragment.

use super::*;

fn heap_bytes(names: &RefCell<Names>) -> usize {
    let mut bytes = 0;
    names.borrow().heap_report(&mut |_, _, size| bytes += size);
    bytes
}

fn build(owner: u64, fragment_number: u32) -> u64 {
    let _scope = fragment(owner, fragment_number);
    let origin = element();
    let name = named(origin);
    let _phase = phase(name, Phase::Request);
    request()
}

#[test]
fn request_identity_belongs_to_the_constructing_fragment() {
    let names = Rc::new(RefCell::new(Names::default()));
    let _frame = begin(names.clone());
    let origin = { let _owner = fragment(30, 4); element() };
    let requested = {
        let _transport = fragment(100, 0);
        let name = named(origin);
        let _phase = phase(name, Phase::Request);
        request()
    };
    let replayed = {
        let _transport = fragment(200, 9);
        let name = named(origin);
        let _phase = phase(name, Phase::Request);
        request()
    };
    assert_eq!(requested, replayed);
    let identity = names.borrow().identity(requested).unwrap();
    assert_eq!((identity.owner, identity.fragment), (30, 4));
}

#[test]
fn exact_box_fragment_local_names_reuse_after_rebuild_and_culling() {
    let names = Rc::new(RefCell::new(Names::default()));
    let first;
    {
        let _frame = begin(names.clone());
        build(10, 0);
        first = build(20, 2);
        assert_eq!(first, build(20, 2), "band rebuild uses the accepted occurrence");
        assert_ne!(first, build(20, 3), "column copies have explicit distinct occurrences");
        assert_ne!(first, build(20 + (1 << 32), 2), "slot generation participates");
    }
    let count = names.borrow().identities.len();
    {
        let _frame = begin(names.clone());
        assert_eq!(first, build(20, 2), "culling a sibling does not renumber a box");
    }
    assert_eq!(count, names.borrow().identities.len(), "replay does not grow names");
    let key = names.borrow().identity(first).unwrap();
    assert_eq!((key.owner, key.fragment), (20, 2));
    assert!(key.local > 0);
}

#[test]
fn probe_names_do_not_shift_accepted_names_or_escape_their_frame() {
    let names = Rc::new(RefCell::new(Names::default()));
    let expected;
    {
        let _frame = begin(names.clone());
        expected = build(20, 0);
    }
    {
        let _frame = begin(names.clone());
        {
            let _measure = measure();
            assert!(measuring());
            assert_ne!(expected, build(20, 0));
        }
        assert_eq!(expected, build(20, 0));
    }
    assert!(!on());
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _frame = begin(names);
        let _scope = fragment(20, 0);
        panic!("abandoned pass");
    }));
    assert!(result.is_err());
    assert!(!on());
}

#[test]
fn frame_transport_wrappers_do_not_alias_or_rename_document_elements() {
    let names = Rc::new(RefCell::new(Names::default()));
    let expected;
    {
        let _frame = begin(names.clone());
        expected = build(0, 0);
    }
    names.borrow_mut().freeze();
    let count = names.borrow().identities.len();
    {
        let _frame = begin(names.clone());
        let transport = element();
        let named = named(transport);
        let _request = phase(named, Phase::Request);
        assert_eq!(build(0, 0), expected);
    }
    assert_eq!(count, names.borrow().identities.len());
}

#[test]
fn retrying_a_fragment_outside_its_construction_scope_reuses_its_name() {
    let names = Rc::new(RefCell::new(Names::default()));
    let _frame = begin(names.clone());
    let make = || { let _owner = fragment(0, 0); element() };
    let first = named(make());
    assert_eq!(first, named(make()), "a root retry keeps its local identity");
    let count = names.borrow().identities.len();
    names.borrow_mut().freeze();
    assert_eq!(first, named(make()));
    assert_eq!(count, names.borrow().identities.len());
}

#[test]
fn nested_producers_share_ordinals_without_aliasing_their_outputs() {
    let names = Rc::new(RefCell::new(Names::default()));
    let _frame = begin(names);
    let build = || {
        let _outer = fragment(42, 0);
        let first = element();
        let second = { let _inner = fragment(42, 0); element() };
        let third = element();
        assert_ne!(first, second);
        assert_ne!(second, third);
        assert_ne!(first, third);
        [first, second, third]
    };
    assert_eq!(build(), build(), "a rebuilt fragment keeps all local names");
}

#[test]
fn probe_identity_storage_is_bounded_independently_of_measurement_count() {
    let names = Rc::new(RefCell::new(Names::default()));
    let _frame = begin(names.clone());
    let accepted = build(20, 2);
    // Warm the probe root before comparing storage for additional measurements.
    { let _measure = measure(); build(20, 2); }
    let before = heap_bytes(&names);
    let mut previous = 0;
    for _ in 0..10_000 {
        let _measure = measure();
        let probe = build(20, 2);
        assert_ne!(probe, previous);
        assert_ne!(probe, accepted);
        assert_eq!(names.borrow().identity(probe).unwrap().fragment, u32::MAX);
        previous = probe;
    }
    assert_eq!(heap_bytes(&names), before, "probe names must not retain measurement history");
    assert_eq!(build(20, 2), accepted);
}

#[test]
fn probes_of_preconstructed_elements_cannot_escape_into_accepted_names() {
    let names = Rc::new(RefCell::new(Names::default()));
    let _frame = begin(names.clone());
    let origin = { let _owner = fragment(20, 2); element() };
    let accepted = named(origin);
    let before = heap_bytes(&names);
    for _ in 0..10_000 {
        let _measure = measure();
        let probe = named(origin);
        assert_eq!(names.borrow().identity(probe).unwrap().fragment, u32::MAX);
        // A reused element can enter its request phase without being named again.
        let _phase = phase(accepted, Phase::Request);
        let request = request();
        assert_eq!(names.borrow().identity(request).unwrap().fragment, u32::MAX);
    }
    assert_eq!(heap_bytes(&names), before, "reused elements must not retain probe history");
    assert_eq!(named(origin), accepted);
}

#[test]
fn acceptance_releases_probe_names_and_records_without_renumbering_fragments() {
    use crate::solved::{SolvedLayout, SolvedNode};
    use crate::solved::record::{AnswerKey, Output, Read};
    let layout = SolvedLayout::document();
    let names = layout.0.borrow().names.clone().unwrap();
    let (accepted, probe, identity);
    {
        let _frame = begin(names.clone());
        accepted = build(20, 2);
        identity = names.borrow().identity(accepted);
        let mut last = 0;
        for _ in 0..1024 {
            let _measure = measure();
            last = build(20, 2);
        }
        probe = last;
    }
    {
        let mut record = layout.0.borrow_mut();
        record.nodes.insert((accepted, 1), SolvedNode::default());
        record.nodes.insert((probe, 1), SolvedNode::default());
        record.answers.insert(AnswerKey { node: probe, pass: 1, read: Read::Memo, args: 0 }, Box::new(7u32));
        record.outputs.insert(probe, Output { value: Rc::new(7u32), report: |_, _| {}, publication: |_, _, _| {} });
    }
    let sealed = layout.accept().unwrap();
    assert_eq!((sealed.nodes(), sealed.answers(), sealed.outputs()), (1, 0, 0));
    assert_eq!(names.borrow().identity(probe), None);
    assert_eq!(names.borrow().identity(accepted), identity);
    let count = names.borrow().identities.len();
    let _frame = begin(names.clone());
    assert_eq!(build(20, 2), accepted);
    assert_eq!(names.borrow().identities.len(), count);
}
