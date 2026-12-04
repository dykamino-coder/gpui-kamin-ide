//! Страницы вкладов (чат/plan/todos/agents/console): стор HTML и мост.
//! (чат/plan/todos/agents/console). Мост:
//!   вебвью → расширение: window.ipc.postMessage → ipc-handler →
//!     WS kamin:webview:inbound(viewId, msg)  (viewId кодируем в ipc-body)
//!   расширение → вебвью: kamin:webview:post {batch} →
//!     evaluate_script(window.__kaminDeliver([...]))

use crate::host::events::TermEvent;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde_json::Value;

pub const CHAT_VIEW_ID: &str = "claudeBridgeChat";

/// HTML вью по viewId — отдаётся custom-протоколом `kamin://`.
/// (file:// и вставка строкой не годятся: предел в 2МБ и разбор адреса
/// на source-URI без authority; kamin → http://kamin.localhost — валидный.)
/// Вместе с HTML храним НОМЕР ВЕРСИИ: по нему отрисовка узнаёт «страница
/// сменилась», не копируя саму страницу. Раньше сравнивали содержимое, и
/// каждый кадр клонировались все страницы моста — мегабайты копий на кадр
/// (замер: кадр интерфейса 43 мс).
static HTML_STORE: OnceLock<Mutex<HashMap<String, (String, u64)>>> = OnceLock::new();

fn html_store() -> &'static Mutex<HashMap<String, (String, u64)>> {
    HTML_STORE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// HTML вью для composition-моста (WebResourceRequested).
/// URL вью в статик-хосте. ОДИН источник формы пути: и `stage_html`, и
/// догоняющая навигация czShared должны давать одинаковый адрес.
pub fn view_url(view_id: &str) -> String {
    format!("http://kamin.localhost/{view_id}")
}

pub fn stored_html(view_id: &str) -> Option<String> {
    let key = crate::host::webview_owner::key(view_id);
    let html = html_store()
        .lock()
        .unwrap()
        .get(&key)
        .map(|(h, _)| h.clone());
    html.map(|h| format!("{}{h}", crate::host::webview_state::bootstrap(&key)))
}

/// Версия страницы вью: растёт с каждой новой. Дёшево — без копии страницы.
pub fn html_rev(view_id: &str) -> Option<u64> {
    html_store()
        .lock()
        .unwrap()
        .get(&crate::host::webview_owner::key(view_id))
        .map(|(_, r)| *r)
}

/// Есть ли загруженный HTML у вью (иначе карта показывает плейсхолдер).
pub fn has_html(view_id: &str) -> bool {
    html_store()
        .lock()
        .unwrap()
        .contains_key(&crate::host::webview_owner::key(view_id))
}

/// probe: выкинуть HTML вью из стора — панель снова уходит в ветку загрузки.
/// Нужно, чтобы снять кадр карточки терминальной ошибки (досье 71).
pub fn drop_html(view_id: &str) {
    let key = crate::host::webview_owner::key(view_id);
    html_store().lock().unwrap().remove(&key);
    reload_set().lock().unwrap().remove(&key);
}

/// Вью, чью страницу следующий HTML перезагрузит даже без изменений.
static RELOAD: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn reload_set() -> &'static Mutex<HashSet<String>> {
    RELOAD.get_or_init(Default::default)
}

/// Хост сменился: страницы прежнего расширения перезагрузить с первым HTML
/// нового (`host/rebind.rs`). Сами страницы до того живут как были.
pub fn reload_on_next_html() {
    let ids: Vec<String> = html_store().lock().unwrap().keys().cloned().collect();
    reload_set().lock().unwrap().extend(ids);
}

/// Положить HTML вью в стор; вернуть URL для навигации.
pub fn stage_html(view_id: &str, html: String) -> String {
    let key = crate::host::webview_owner::key(view_id);
    let view_id = key.as_str();
    let reload = reload_set().lock().unwrap().remove(view_id);
    {
        let mut store = html_store().lock().unwrap();
        // Тот же HTML — НЕ бампать rev: рост rev перезагружает iframe
        // (`ensure_html_view`), а повторную отдачу того же HTML экстеншен
        // делает на каждый повторный resolve. Живое вью с работающим
        // скриптом перегружать из-за идентичной страницы нельзя.
        if !reload
            && let Some((old, _)) = store.get(view_id)
            && *old == html
        {
            return view_url(&crate::host::webview_owner::view_id(view_id));
        }
        static REVISIONS: AtomicU64 = AtomicU64::new(1);
        let rev = REVISIONS.fetch_add(1, Ordering::Relaxed);
        store.insert(view_id.to_string(), (html, rev));
    }
    // Путь = РОВНО `/{view_id}`: бандл Customize определяет свой раздел из
    // `location.pathname`, снимая ведущий «/» и префикс `claudeBridgeCz`
    // (`CustomizeContentPanel.tsx:8-11`). С сегментом `/view/` регекс не
    // совпадал, раздел не распознавался и страница рисовала ПУСТОТУ.
    view_url(&crate::host::webview_owner::view_id(view_id))
}

/// Разобрать сообщение страницы и передать расширению.
///
/// Страница шлёт POST на `/__ipc`, его принимает `web/scheme.rs`.
pub fn handle_inbound(body: String) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(&body) else {
        return false;
    };
    if v.get("__kaminState").and_then(Value::as_bool) == Some(true) {
        return crate::host::webview_state::receive(&v);
    }
    let view_id = v
        .get("__view")
        .and_then(Value::as_str)
        .unwrap_or(CHAT_VIEW_ID)
        .to_owned();
    let owner = crate::host::webview_owner::key(&view_id);
    if !crate::host::webview_state::accepts_document(
        &owner,
        v.get("document").and_then(Value::as_u64).unwrap_or(0),
    ) {
        return false;
    }
    // Поток страницы отпускаем сразу: отправка расширению блокирующая.
    std::thread::spawn(move || {
        if !crate::host::webview_owner::active(&owner)
            || !crate::host::webview_state::accepts_document(
                &owner,
                v.get("document").and_then(Value::as_u64).unwrap_or(0),
            )
        {
            return;
        }
        if v.get("__kaminWebview").and_then(Value::as_bool) != Some(true) {
            return;
        }
        // Первый inbound = скрипт вью жив → снять load-cover
        if let Some(tx) = crate::host_link::event_tx() {
            let _ = tx.try_send(crate::host_link::ShellEvent::Term(TermEvent::WebviewAlive(
                owner.clone(),
            )));
        }
        let msg = v.get("msg").cloned().unwrap_or(Value::Null);
        // `chat:bound` — чат отчитался, ЧТО он сейчас реально показывает
        // (боундится только на активный таб). Быстрый локальный сигнал для
        // шторки переключения: полный круг через bridgeShowing-метаданные
        // (вебвью → расширение → host → снапшот) занимает 0.7-1.5 с и держал
        // шторку над УЖЕ правильным контентом; этот путь укладывается в грейс.
        if view_id == CHAT_VIEW_ID
            && msg.get("channel").and_then(Value::as_str) == Some("chat:bound")
        {
            eprintln!(
                "[wv:bound] {} t+{:.2}s",
                msg.get("args")
                    .and_then(|a| a.get(0))
                    .and_then(Value::as_str)
                    .unwrap_or("?"),
                crate::host_link::t0().elapsed().as_secs_f32()
            );
            if let Some(tx) = crate::host_link::event_tx() {
                let _ = tx.try_send(crate::host_link::ShellEvent::ChatBound);
            }
        }
        // Парная строка к `[wv:post]`: по двум видно, что обмен идёт в обе
        // стороны — на это и опирается стенд `scripts/check_chat_ipc.py`.
        eprintln!("[wv:inbound] {view_id}");
        if let Some(client) = crate::host_link::client() {
            // Только send: ответ придёт отдельным `kamin:webview:post`.
            client.send(
                "kamin:webview:inbound",
                vec![serde_json::json!(view_id), msg, serde_json::json!(owner)],
            );
        }
    });
    true
}
