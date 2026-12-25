//! Владельцы тостов хоста: тост живёт не дольше своего владельца.
//!
//! Владелец — путь (`<extension>/tab/<id>/resume`). Закрыть владельца —
//! снять все его тосты и тосты всех вложенных путей: вкладка закрывает и
//! свой «resume», и свой вопрос, а закрытие вопроса не трогает остальное.
//! Тосту без владельца сюда не попасть — снимает его только пользователь.

use std::collections::HashMap;

#[derive(Default)]
pub struct ToastOwners {
    by_toast: HashMap<String, String>,
}

impl ToastOwners {
    /// Тост `toast_id` принадлежит `owner` (повторный показ — тот же тост).
    pub fn own(&mut self, toast_id: &str, owner: &str) {
        self.by_toast
            .insert(toast_id.to_string(), owner.to_string());
    }

    /// Тост снят окончательно — владелец больше не держит его.
    pub fn forget(&mut self, toast_id: &str) {
        self.by_toast.remove(toast_id);
    }

    /// Тосты, которые снимает закрытие `owner`: его собственные и вложенных путей.
    pub fn owned_by(&self, owner: &str) -> Vec<String> {
        let mut ids: Vec<String> = self
            .by_toast
            .iter()
            .filter(|(_, o)| within(o, owner))
            .map(|(id, _)| id.clone())
            .collect();
        ids.sort();
        ids
    }
}

/// `path` равен `owner` или вложен в него по границе сегмента.
fn within(path: &str, owner: &str) -> bool {
    path == owner
        || path
            .strip_prefix(owner)
            .is_some_and(|rest| rest.starts_with('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owners() -> ToastOwners {
        let mut o = ToastOwners::default();
        o.own("shellreq-1", "ext/tab/a/resume");
        o.own("shellreq-2", "ext/tab/a/question/q1");
        o.own("shellreq-3", "ext/tab/ab/resume");
        o.own("shellreq-4", "ext/tab/b/resume");
        o
    }

    #[test]
    fn закрытие_вкладки_снимает_все_её_тосты_и_только_их() {
        assert_eq!(owners().owned_by("ext/tab/a"), ["shellreq-1", "shellreq-2"]);
    }

    #[test]
    fn закрытие_вложенного_владельца_не_трогает_соседей() {
        assert_eq!(owners().owned_by("ext/tab/a/question/q1"), ["shellreq-2"]);
    }

    #[test]
    fn снятый_тост_больше_не_принадлежит_никому() {
        let mut o = owners();
        o.forget("shellreq-1");
        assert_eq!(o.owned_by("ext/tab/a"), ["shellreq-2"]);
    }
}
