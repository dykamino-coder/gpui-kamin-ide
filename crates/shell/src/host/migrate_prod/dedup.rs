//! Чистая нормализация собственного стора миграции.
/// Дедуп стора сессий: у прод- и gpui-сторов ОДНИ И ТЕ ЖЕ проекты/чаты живут
/// под разными id (каждая сторона генерила свои), поэтому union по id плодит
/// дубли групп в сайдбаре. Схлопываем: проекты — по folderPath (без папки —
/// по имени), сессии — по conversationId из metadata.bridge (иначе по id);
/// из дублей выживает запись с бОльшим lastOpened, projectId переписывается
/// на выжившего. Идемпотентно; зовётся на каждом буте (самолечение).
pub(super) fn dedup_sessions_store(own_v: &mut serde_json::Value) -> bool {
    let mut changed = false;
    // Проекты: ключ идентичности.
    let proj_key = |p: &serde_json::Value| -> String {
        let folder = p
            .get("folderPath")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .replace('/', "\\")
            .to_lowercase();
        if folder.is_empty() {
            format!(
                "name:{}",
                p.get("name").and_then(|v| v.as_str()).unwrap_or("")
            )
        } else {
            format!("folder:{}", folder.trim_end_matches('\\'))
        }
    };
    let mut id_remap: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    if let Some(projects) = own_v.get_mut("projects").and_then(|v| v.as_array_mut()) {
        let mut kept_by_key: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        let before = projects.len();
        projects.retain(|p| {
            let key = proj_key(p);
            let id = p
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            match kept_by_key.get(&key) {
                Some(kept_id) => {
                    id_remap.insert(id, kept_id.clone());
                    false
                }
                None => {
                    kept_by_key.insert(key, id);
                    true
                }
            }
        });
        changed |= projects.len() != before;
    }
    if let Some(sessions) = own_v.get_mut("sessions").and_then(|v| v.as_array_mut()) {
        // Переназначить сессии схлопнутых проектов.
        for s in sessions.iter_mut() {
            let pid = s
                .get("projectId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            if let Some(new_pid) = id_remap.get(&pid) {
                s["projectId"] = serde_json::json!(new_pid);
                changed = true;
            }
        }
        // Дедуп чатов: conversationId — иначе id.
        let sess_key = |s: &serde_json::Value| -> String {
            s.pointer("/metadata/bridge/conversationId")
                .and_then(|v| v.as_str())
                .map(|c| format!("conv:{c}"))
                .unwrap_or_else(|| {
                    format!("id:{}", s.get("id").and_then(|v| v.as_str()).unwrap_or(""))
                })
        };
        let last_opened =
            |s: &serde_json::Value| s.get("lastOpened").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let mut best: std::collections::HashMap<String, (usize, f64)> =
            std::collections::HashMap::new();
        for (i, s) in sessions.iter().enumerate() {
            let k = sess_key(s);
            let lo = last_opened(s);
            match best.get(&k) {
                Some((_, prev)) if *prev >= lo => {}
                _ => {
                    best.insert(k, (i, lo));
                }
            }
        }
        let keep: std::collections::HashSet<usize> = best.values().map(|(i, _)| *i).collect();
        if keep.len() != sessions.len() {
            let mut i = 0;
            sessions.retain(|_| {
                let k = keep.contains(&i);
                i += 1;
                k
            });
            changed = true;
        }
    }
    changed
}
