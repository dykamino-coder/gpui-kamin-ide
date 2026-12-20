//! Queue limits and document identity, independent of CEF and global test state.
use super::*;

fn address(incarnation: u64) -> Address {
    Address {
        owner: "owner".into(),
        document: 1,
        incarnation,
    }
}

#[test]
fn host_audit_outbox_bounds_each_view_and_reclaims_all_bytes_on_close() {
    let mut pending = Pending::default();
    for _ in 0..MAX_COUNT {
        pending.insert("a", address(1), "[]".into()).unwrap();
    }
    assert!(pending.insert("a", address(1), "[]".into()).is_err());
    pending.insert("b", address(2), "[]".into()).unwrap();
    assert_eq!(pending.remove("a").len(), MAX_COUNT);
    assert_eq!(pending.bytes, 2);
    assert_eq!(pending.remove("b").len(), 1);
    assert_eq!(pending.bytes, 0);
    assert!(pending.views.is_empty());
    for id in ["a", "b", "c", "d"] {
        pending
            .insert(id, address(1), "x".repeat(VIEW_BYTES))
            .unwrap();
    }
    assert!(pending.insert("e", address(1), "[]".into()).is_err());
    assert!(pending.insert("a", address(1), "[]".into()).is_err());
    pending.remove("a");
    pending
        .insert("e", address(1), "x".repeat(VIEW_BYTES))
        .unwrap();
    assert_eq!(pending.bytes, MAX_BYTES);
}

#[test]
fn host_audit_outbox_same_html_new_renderer_cannot_take_old_tail() {
    let mut pending = Pending::default();
    pending.insert("view", address(1), "[1]".into()).unwrap();
    pending.insert("view", address(2), "[2]".into()).unwrap();
    let (current, rejected) = pending.drain_current("view", &address(2));
    assert_eq!(current.len(), 1);
    assert_eq!(current[0].json, "[2]");
    assert_eq!(rejected.len(), 1);
    assert_eq!(rejected[0].json, "[1]");
    assert_eq!(pending.bytes, 0);
}
