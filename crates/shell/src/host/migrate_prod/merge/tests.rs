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

#[test]
fn invalid_last_section_does_not_commit_earlier_sections() {
    let dir = crate::test_temp::dir("migration-late-error");
    let prod = dir.join("source.json");
    let own = dir.join("own.json");
    for bad in [
        br#"{"config":{"token":"source"},"savedSessionsByToken":null}"#.as_slice(),
        br#"{"config":{"token":"source"},"savedSessionsByToken":{"a":{}}}"#,
        br#"{"savedSessionsByToken":{"a":[{"conversationId":"one"}]},"basePromptByToken":42}"#,
    ] {
        crate::atomic_file::replace(&prod, bad).unwrap();
        assert_eq!(
            merge_bridge_config(&prod, &own).unwrap_err().kind(),
            io::ErrorKind::InvalidData
        );
        assert!(!own.exists());
    }
}

#[test]
fn sessions_are_merged_within_each_bucket_and_keep_the_local_record() {
    let dir = crate::test_temp::dir("migration-buckets");
    let prod = dir.join("source.json");
    let own = dir.join("own.json");
    write_json_atomic(
        &prod,
        &serde_json::json!({
            "config": {"token": "source"},
            "savedSessionsByToken": {
                "a": [{"conversationId":"one"}, {"conversationId":"two"}],
                "b": [{"conversationId":"one"}]
            }
        }),
    )
    .unwrap();
    write_json_atomic(
        &own,
        &serde_json::json!({
            "config": {"token": "local"},
            "savedSessionsByToken": {"a": [{"conversationId":"one","local":true}]}
        }),
    )
    .unwrap();
    assert_eq!(merge_bridge_config(&prod, &own).unwrap(), 2);
    let saved = read_json(&own).unwrap();
    assert_eq!(saved["config"]["token"], "local");
    assert_eq!(saved["savedSessionsByToken"]["a"][0]["local"], true);
    assert_eq!(
        saved["savedSessionsByToken"]["a"][1]["conversationId"],
        "two"
    );
    assert_eq!(
        saved["savedSessionsByToken"]["b"][0]["conversationId"],
        "one"
    );
    assert_eq!(merge_bridge_config(&prod, &own).unwrap(), 0);
}
