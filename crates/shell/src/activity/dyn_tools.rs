//! Динамические тулы и вью расширений: реестр и запросы.

use std::sync::{LazyLock, Mutex, PoisonError};

/// Одно вью контейнера (`contributes.views[]`).
#[derive(Clone, Debug)]
pub struct DynView {
    pub id: String,
    pub name: String,
    /// `contributes.views[].type == "webview"`; иначе — TreeDataProvider-вью.
    pub webview: bool,
    /// The page fills the panel and draws in its head beside the tabs. Only
    /// for the one view of a container.
    pub own_head: bool,
}
/// Contributed тул (view-контейнер расширения из registry: activitybar/
/// auxiliarybar): id контейнера, label/icon (codicon-имя) контейнера и ВСЕ
/// его вью — тело панели рисует их стопкой (`ContributedContainerBody`).
#[derive(Clone, Debug)]
pub struct DynTool {
    pub id: String,
    pub label: String,
    pub icon: String,
    /// `viewContainers[].location` — нужна reveal'у, чтобы непринятый
    /// контейнер лёг в слот по умолчанию (`ipc.ts:313`)
    pub location: String,
    pub views: Vec<DynView>,
}
pub(crate) fn dyn_tools() -> &'static std::sync::Mutex<Vec<DynTool>> {
    static S: std::sync::OnceLock<std::sync::Mutex<Vec<DynTool>>> = std::sync::OnceLock::new();
    S.get_or_init(Default::default)
}
pub fn set_dyn_tools(tools: Vec<DynTool>) {
    let now = known(&tools);
    *dyn_tools().lock().unwrap() = tools;
    remember(now);
}

/// The names and icons of the tools as they were in the last run, until the
/// extensions have told theirs: their places in the strips are saved, and
/// without a name a tool came later and pushed what stood beside it.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct Known {
    id: String,
    label: String,
    icon: String,
}

const KNOWN: &str = "knownTools";
static LAST_RUN: LazyLock<Mutex<Option<Vec<Known>>>> = LazyLock::new(|| Mutex::new(Some(saved())));

fn saved() -> Vec<Known> {
    crate::layout_store::load_raw_key(KNOWN)
        .and_then(|list| serde_json::from_value(list).ok())
        .unwrap_or_default()
}

fn known(tools: &[DynTool]) -> Vec<Known> {
    let of = |tool: &DynTool| Known {
        id: tool.id.clone(),
        label: tool.label.clone(),
        icon: tool.icon.clone(),
    };
    tools.iter().map(of).collect()
}

/// From here on only what is registered counts.
fn remember(now: Vec<Known>) {
    if saved() != now {
        crate::layout_store::save_patch(serde_json::json!({ KNOWN: now }));
    }
    *LAST_RUN.lock().unwrap_or_else(PoisonError::into_inner) = None;
}

/// (label, icon) of a tool that is still to come.
pub(super) fn of_last_run(id: &str) -> Option<(String, String)> {
    let last = LAST_RUN.lock().unwrap_or_else(PoisonError::into_inner);
    let tool = last.as_ref()?.iter().find(|tool| tool.id == id)?;
    Some((tool.label.clone(), tool.icon.clone()))
}
pub fn dyn_tools_list() -> Vec<DynTool> {
    dyn_tools().lock().unwrap().clone()
}
/// Тул-одиночка: существует ровно в одном слоте. Открыть копию в другой
/// панели нельзя — только перетащить. Сейчас это ВСЕ contributed-тулы (вью
/// расширений: вебвью один, второй экземпляр нечем наполнить).
/// The page that draws in the head of the panel where the tool `id` stands.
pub fn page_head(id: &str) -> Option<String> {
    let tools = dyn_tools().lock().unwrap();
    let view = tools.iter().find(|t| t.id == id)?.views.first()?;
    view.own_head.then(|| view.id.clone())
}
/// Есть ли id в реестре contributed (без клонирования записи).
pub fn dyn_has(id: &str) -> bool {
    dyn_tools().lock().unwrap().iter().any(|t| t.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tool_has_its_name_before_its_extension_is_there() {
        let tool = |id: &str, label: &str| DynTool {
            id: id.into(),
            label: label.into(),
            icon: "tools".into(),
            location: "auxiliarybar".into(),
            views: Vec::new(),
        };
        let was = known(&[tool("known-tools-a", "A"), tool("known-tools-b", "B")]);
        let kept = serde_json::from_value(serde_json::json!(was)).unwrap();
        *LAST_RUN.lock().unwrap() = Some(kept);
        let name = |id| crate::activity::lookup_any(id).map(|(label, _)| label);
        assert_eq!(name("known-tools-b").as_deref(), Some("B"));
        // The extension has another name for one now, and the other one is gone.
        remember(Vec::new());
        assert_eq!(name("known-tools-b"), None);
    }
}
