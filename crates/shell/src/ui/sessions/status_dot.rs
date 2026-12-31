//! What the extension says about a chat, and how long it has been working.

use gpui::prelude::*;
use gpui::{AnyElement, Rgba, SharedString, div, px};
use kamin_model::Session;

fn flag(s: &Session, name: &str) -> bool {
    let value = s.metadata.as_ref().and_then(|m| m.get(name));
    value.and_then(|v| v.as_bool()).unwrap_or(false)
}

/// The chat waits for a person: an open question, plan, permission or form. The
/// list, the tab and the button of the hidden tabs show it alike.
pub(crate) fn waits_for_person(s: &Session) -> bool {
    flag(s, "bridgeAsks")
}

pub(crate) const WAITING_TIP: &str = "Waiting for you";

pub(crate) fn working(s: &Session) -> bool {
    flag(s, "bridgeWorking")
}

fn word<'a>(s: &'a Session, name: &str) -> Option<&'a str> {
    s.metadata.as_ref()?.get(name)?.as_str()
}

pub(crate) fn bridge_status(s: &Session) -> Option<&str> {
    word(s, "bridgeStatus")
}

/// The chat cannot go on. The text says why, where the extension knows it.
pub(crate) fn problem(s: &Session) -> Option<&str> {
    let failed = bridge_status(s) == Some("error");
    failed.then(|| {
        let reason = word(s, "bridgeProblem").filter(|reason| !reason.is_empty());
        reason.unwrap_or("This chat has a problem")
    })
}

/// One priority for the sidebar, tabs and overflow. A fixed pin can take
/// the place of an idle mark only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Activity<'a> {
    Problem(&'a str),
    Waiting,
    Working,
    Idle,
}

pub(crate) fn activity(s: &Session) -> Activity<'_> {
    if let Some(reason) = problem(s) {
        Activity::Problem(reason)
    } else if waits_for_person(s) {
        Activity::Waiting
    } else if working(s) {
        Activity::Working
    } else {
        Activity::Idle
    }
}

/// The time a chat has been working. A second repaints this label alone, not
/// the window.
pub(crate) fn elapsed(s: &Session, color: Rgba) -> AnyElement {
    let since = working_since(&s.id);
    let elapsed = crate::ui::anim_tick::now().saturating_sub(since);
    // The box is as wide as the label's length asks: when that changes the
    // parent is laid out again.
    if let Some(at) = next_shape_change(elapsed) {
        crate::ui::anim_tick::repaint_at(since + at);
    }
    let text = move |label: String| {
        div()
            .whitespace_nowrap()
            .text_size(px(kamin_metrics::FS_XS))
            .text_color(color)
            .child(label)
    };
    let sizer = text(shape(&crate::ui::anim_tick::elapsed_label(elapsed))).invisible();
    crate::ui::ticking::ticking(
        SharedString::from(format!("sdot-time-{}", s.id)),
        1000,
        move |_| {
            let elapsed = crate::ui::anim_tick::now().saturating_sub(since);
            text(crate::ui::anim_tick::elapsed_label(elapsed)).into_any_element()
        },
    )
    .flex_shrink_0()
    .sizer(sizer)
    .into_any_element()
}

/// Шаблон подписи: цифры — нулями (ширина та же при моноширинных цифрах).
fn shape(label: &str) -> String {
    label
        .chars()
        .map(|c| if c.is_ascii_digit() { '0' } else { c })
        .collect()
}

/// Когда (мс от старта) у подписи `elapsed_label` меняется число знаков.
fn next_shape_change(elapsed: u64) -> Option<u64> {
    const AT: [u64; 5] = [10_000, 60_000, 600_000, 3_600_000, 36_000_000];
    AT.into_iter().find(|&at| at > elapsed)
}

/// Когда сессия начала работать (мс общих часов `anim_tick`). В метаданных
/// только флаг `bridgeWorking`, поэтому момент — первый рендер с флагом.
static WORKING_SINCE: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<String, u64>>,
> = std::sync::LazyLock::new(Default::default);

fn working_since(id: &str) -> u64 {
    let mut map = WORKING_SINCE.lock().unwrap_or_else(|e| e.into_inner());
    *map.entry(id.to_string())
        .or_insert_with(crate::ui::anim_tick::now)
}

/// Forgets when a chat began: those that no longer work or are gone.
pub(crate) fn retain_working(sessions: &[Session]) {
    let busy: std::collections::HashSet<&str> = sessions
        .iter()
        .filter(|s| working(s))
        .map(|s| s.id.as_str())
        .collect();
    if let Ok(mut map) = WORKING_SINCE.lock() {
        map.retain(|id, _| busy.contains(id.as_str()));
    }
}

#[cfg(test)]
mod tests {
    use super::{Activity, activity, next_shape_change, problem, shape, waits_for_person};

    fn chat(metadata: serde_json::Value) -> kamin_model::Session {
        serde_json::from_value(serde_json::json!({
            "id": "a", "name": "A", "projectId": "p", "lastOpened": 0.0, "createdAt": 0.0,
            "pinned": true, "metadata": metadata,
        }))
        .expect("a session")
    }

    #[test]
    fn trouble_precedes_a_question_then_work_then_idle() {
        use serde_json::json;
        let s = chat(json!({
            "bridgeWorking": true, "bridgeAsks": true, "bridgeStatus": "error", "bridgeProblem": "Offline"
        }));
        assert_eq!(activity(&s), Activity::Problem("Offline"));
        let asking = chat(json!({"bridgeWorking": true, "bridgeAsks": true}));
        assert_eq!(activity(&asking), Activity::Waiting);
        assert_eq!(
            activity(&chat(json!({"bridgeWorking": true}))),
            Activity::Working
        );
        assert_eq!(activity(&chat(json!({}))), Activity::Idle);
    }

    #[test]
    fn a_chat_waits_only_while_the_bridge_says_so() {
        assert!(waits_for_person(&chat(
            serde_json::json!({"bridgeAsks": true})
        )));
        assert!(!waits_for_person(&chat(
            serde_json::json!({"bridgeAsks": false})
        )));
        assert!(!waits_for_person(&chat(
            serde_json::json!({"bridgeWorking": true})
        )));
        assert!(!waits_for_person(&chat(serde_json::Value::Null)));
    }

    #[test]
    fn a_problem_says_why_and_only_while_it_lasts() {
        let signed_out = chat(serde_json::json!({
            "bridgeStatus": "error", "bridgeProblem": "Antigravity is signed out"
        }));
        assert_eq!(problem(&signed_out), Some("Antigravity is signed out"));
        let silent = chat(serde_json::json!({"bridgeStatus": "error", "bridgeProblem": ""}));
        assert_eq!(problem(&silent), Some("This chat has a problem"));
        let over = chat(serde_json::json!({
            "bridgeStatus": "connected", "bridgeProblem": "Antigravity is signed out"
        }));
        assert_eq!(problem(&over), None);
    }

    #[test]
    fn the_label_box_changes_only_with_the_label_length() {
        assert_eq!(shape("1:05"), "0:00");
        assert_eq!(next_shape_change(9_999), Some(10_000));
        assert_eq!(next_shape_change(10_000), Some(60_000));
        assert_eq!(next_shape_change(36_000_000), None);
    }
}
