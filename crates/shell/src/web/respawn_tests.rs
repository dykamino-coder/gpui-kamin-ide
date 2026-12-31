//! Прежние инварианты восстановления перенесены с глобального плана в автомат экземпляра.
//! Глобальная миграция удалена: отказ и бюджет принадлежат только своему renderer.
use super::retry::STABLE;
use super::*;

#[test]
fn host_audit_healthy_and_young_renderers_are_not_restarted() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let healthy = r.request("healthy", "owner", None, false, now).unwrap();
    r.created("healthy", healthy, (), now).unwrap();
    r.proof("healthy", healthy, true, true, now);
    let young = r.request("young", "owner", None, false, now).unwrap();
    r.created("young", young, (), now).unwrap();
    r.answered("young", young, now);
    assert!(
        r.overdue(now + DEADLINE - Duration::from_millis(1))
            .is_empty()
    );
    assert_eq!(r.entries["healthy"].phase, Phase::Ready);
    r.suspend("young");
    assert!(r.overdue(now + DEADLINE).is_empty());
}

#[test]
fn host_audit_fallback_rejects_late_accelerated_creation_and_stays_local() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let old = r.request("failed", "owner", None, false, now).unwrap();
    let neighbor = r.request("neighbor", "owner", None, false, now).unwrap();
    r.failure("failed", old, now);
    let new = r
        .request("failed", "owner", None, false, now + Duration::from_secs(1))
        .unwrap();
    assert_eq!(r.created("failed", old, 1, now), Err(1));
    assert!(r.created("failed", new, 2, now).is_ok());
    assert!(!r.entries["failed"].accelerated);
    assert!(r.entries["neighbor"].accelerated);
    assert!(r.current("neighbor", neighbor));
}

#[test]
fn host_audit_recovery_budget_resets_only_after_stable_proven_readiness() {
    let mut r = Runtime::default();
    let now = Instant::now();
    let first = r.request("view", "owner", None, false, now).unwrap();
    r.failure("view", first, now);
    let ready = now + Duration::from_secs(1);
    let second = r.request("view", "owner", None, false, ready).unwrap();
    r.created("view", second, (), ready).unwrap();
    r.proof("view", second, true, true, ready);
    r.failure("view", second, ready + STABLE);
    assert_eq!(r.entries["view"].attempts, 1);
    assert_eq!(r.entries["view"].phase, Phase::Retry);
}
