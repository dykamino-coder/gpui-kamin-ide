//! Изменение одной строки списка. Индекс относится к порядку после изменения.
use crate::{Project, Session, SessionsSnapshot};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDelta {
    pub sequence: u64,
    active_session_id: Option<String>,
    delta: Option<Change>,
}

#[derive(Deserialize)]
struct Change {
    id: String,
    index: i64,
    row: Option<Session>,
    project: Option<Project>,
}

impl SessionDelta {
    pub fn id(&self) -> Option<&str> {
        self.delta.as_ref().map(|change| change.id.as_str())
    }

    /// None требует нового снимка. До окончания проверок список не меняется.
    pub fn apply(self, list: &mut SessionsSnapshot, previous: Option<u64>) -> Option<bool> {
        if previous?.checked_add(1)? != self.sequence {
            return None;
        }
        let mut changed = list.active_session_id != self.active_session_id;
        if let Some(change) = self.delta {
            let rows = &mut list.sessions;
            // Обычная правка сохраняет позицию. Поиск нужен при переносе и удалении.
            let from = usize::try_from(change.index)
                .ok()
                .filter(|&i| rows.get(i).is_some_and(|row| row.id == change.id))
                .or_else(|| rows.iter().position(|row| row.id == change.id));
            if let Some(row) = change.row {
                let to = usize::try_from(change.index).ok()?;
                if row.id != change.id || to > rows.len() - usize::from(from.is_some()) {
                    return None;
                }
                if let Some(project) = change.project
                    && !list.projects.iter().any(|p| p.id == project.id)
                {
                    list.projects.push(project);
                    changed = true;
                }
                if from == Some(to) {
                    changed |= rows[to] != row;
                    rows[to] = row;
                } else {
                    if let Some(index) = from {
                        rows.remove(index);
                    }
                    rows.insert(to, row);
                    changed = true;
                }
            } else if change.index != -1 {
                return None;
            } else if let Some(index) = from {
                rows.remove(index);
                changed = true;
            }
        }
        list.active_session_id = self.active_session_id;
        Some(changed)
    }
}

#[cfg(test)]
mod measure;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn move_update_delete_and_refuse_gaps_without_mutation() {
        let row = |id| json!({"id":id,"name":id,"projectId":"p","lastOpened":1,"createdAt":1});
        let mut list: SessionsSnapshot = serde_json::from_value(json!({
            "sessions":[row("a"),row("b")], "projects":[]
        }))
        .unwrap();
        let apply = |list: &mut SessionsSnapshot, index, previous| {
            serde_json::from_value::<SessionDelta>(json!({
                "sequence":4, "activeSessionId":"a",
                "delta":{"id":"a","index":index,"row":row("a")}
            }))
            .unwrap()
            .apply(list, previous)
        };
        let original = list.clone();
        assert_eq!(apply(&mut list, 1, None), None);
        assert_eq!(apply(&mut list, 1, Some(2)), None);
        assert_eq!(apply(&mut list, 2, Some(3)), None);
        assert_eq!(list, original);
        assert_eq!(apply(&mut list, 1, Some(3)), Some(true));
        assert_eq!(list.sessions[1].id, "a");
        assert_eq!(list.active_session_id.as_deref(), Some("a"));
        let delete: SessionDelta = serde_json::from_value(json!({
            "sequence":5, "activeSessionId":null, "delta":{"id":"b","index":-1}
        }))
        .unwrap();
        assert_eq!(delete.apply(&mut list, Some(4)), Some(true));
        assert_eq!(list.sessions.len(), 1);
        assert_eq!(list.sessions[0].id, "a");
    }
}
