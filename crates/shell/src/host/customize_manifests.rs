//! Страницы Customize прямо из манифестов builtin-расширений (без RPC).

use crate::events::CzContainer;
use crate::host::customize_snapshot::container;
use crate::host::paths::dev_repo;
use serde_json::Value;

/// Страницы Customize ПРЯМО ИЗ МАНИФЕСТОВ builtin-расширений, без RPC к хосту.
///
/// Снапшот реестра идёт через exthost-ребёнка и на холодном старте отвечает
/// десятками секунд (замер: `kamin:extensions:list` упирался в 60-секундный
/// таймаут клиента, пока поднимались MCP-серверы). Ждать его, чтобы показать
/// НАВИГАЦИЮ, незачем: `contributes.viewsContainers.customize` и
/// `contributes.views[<container>]` — статические данные на диске.
pub fn customize_pages_from_manifests() -> Vec<CzContainer> {
    let dir = dev_repo().join("builtin-extensions");
    let Ok(rd) = std::fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out: Vec<CzContainer> = Vec::new();
    for ext in rd.filter_map(std::result::Result::ok) {
        let Ok(raw) = std::fs::read_to_string(ext.path().join("package.json")) else {
            continue;
        };
        let Ok(pkg) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let contributes = pkg.get("contributes");
        // Контейнеры, объявленные в location = customize
        let cz: Vec<&Value> = contributes
            .and_then(|c| c.get("viewsContainers"))
            .and_then(|v| v.get("customize"))
            .and_then(Value::as_array)
            .map(|arr| arr.iter().collect())
            .unwrap_or_default();
        let Some(views) = contributes.and_then(|c| c.get("views")) else {
            continue;
        };
        for c in cz {
            // Контейнер без объявленных вью не показывается.
            let own = c
                .get("id")
                .and_then(Value::as_str)
                .and_then(|id| views.get(id))
                .and_then(Value::as_array);
            if let Some(own) = own {
                out.extend(container(c, |_| own.iter().collect()));
            }
        }
    }
    out
}
