//! Ошибка сохранения не превращает импорт в успешный checkpoint.
use super::super::read_json;
use super::*;

#[test]
fn malformed_stores_are_reported_and_preserved() {
    let dir = crate::test_temp::dir("migration-invalid");
    let prod = dir.join("source.json");
    let own = dir.join("own.json");
    for merge in [merge_sessions_file, merge_bridge_config] {
        for bad in ["{", "[]"] {
            crate::atomic_file::replace(&prod, bad.as_bytes()).unwrap();
            crate::atomic_file::replace(&own, b"{}").unwrap();
            assert!(merge(&prod, &own).is_err());
            assert_eq!(std::fs::read(&own).unwrap(), b"{}");
            crate::atomic_file::replace(&prod, b"{}").unwrap();
            crate::atomic_file::replace(&own, bad.as_bytes()).unwrap();
            assert!(merge(&prod, &own).is_err());
            assert_eq!(std::fs::read(&own).unwrap(), bad.as_bytes());
        }
    }
}

#[test]
fn failed_import_can_be_retried_without_losing_records() {
    let dir = crate::test_temp::dir("migration-retry");
    let prod = dir.join("source.json");
    let own = dir.join("blocked/sessions.json");
    crate::atomic_file::replace(&prod, br#"{"sessions":[{"id":"one","open":true}]}"#).unwrap();
    std::fs::write(dir.join("blocked"), b"blocked").unwrap();
    assert!(merge_sessions_file(&prod, &own).is_err());
    std::fs::remove_file(dir.join("blocked")).unwrap();
    assert_eq!(merge_sessions_file(&prod, &own).unwrap(), 1);
    let stored = read_json(&own).unwrap();
    assert_eq!(stored["sessions"][0]["id"], "one");
    assert_eq!(stored["sessions"][0]["open"], false);
    assert_eq!(merge_sessions_file(&prod, &own).unwrap(), 0);
}

#[test]
fn config_import_reports_failure_and_preserves_own_values_on_retry() {
    let dir = crate::test_temp::dir("migration-config-retry");
    let prod = dir.join("source.json");
    let own = dir.join("blocked/config.json");
    crate::atomic_file::replace(
        &prod,
        br#"{"basePromptByToken":{"a":"incoming","b":"new"}}"#,
    )
    .unwrap();
    std::fs::write(dir.join("blocked"), b"blocked").unwrap();
    assert!(merge_bridge_config(&prod, &own).is_err());
    std::fs::remove_file(dir.join("blocked")).unwrap();
    crate::atomic_file::replace(&own, br#"{"basePromptByToken":{"a":"own"}}"#).unwrap();
    assert_eq!(merge_bridge_config(&prod, &own).unwrap(), 1);
    assert_eq!(read_json(&own).unwrap()["basePromptByToken"]["a"], "own");
    assert_eq!(merge_bridge_config(&prod, &own).unwrap(), 0);
}
