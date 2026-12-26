//! Диагностические наблюдения живут ровно столько же, сколько экземпляр вида.

use super::*;

#[test]
fn observation_cycles_leave_no_retained_entries() {
    let mut runtime = Runtime::<()>::default();
    let now = Instant::now();
    for index in 0..10_000 {
        let id = index.to_string();
        runtime.request(&id, "owner", None, false, now).unwrap();
        assert!(runtime.observe_keyed_mutex(&id, true));
        assert!(!runtime.observe_keyed_mutex(&id, true));
        assert!(runtime.observe_keyed_mutex(&id, false));
        runtime.dispose(&id);
        assert!(!runtime.observe_keyed_mutex(&id, true));
        assert!(runtime.entries.is_empty());
    }
}

#[test]
fn resumed_instance_has_fresh_observation() {
    let mut runtime = Runtime::<()>::default();
    let now = Instant::now();
    runtime.request("view", "owner", None, false, now).unwrap();
    assert!(runtime.observe_keyed_mutex("view", true));
    runtime.suspend("view");
    assert!(!runtime.observe_keyed_mutex("view", false));
    runtime.request("view", "owner", None, false, now).unwrap();
    assert!(runtime.observe_keyed_mutex("view", true));
}
