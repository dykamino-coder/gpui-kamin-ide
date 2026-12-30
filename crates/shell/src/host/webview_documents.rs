//! HTML-документы вебвью: ревизии, хранение и доставка хосту.

use crate::events::TermEvent;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use serde_json::Value;

pub const CHAT_VIEW_ID: &str = "claudeBridgeChat";

/// The view that shows the chat of this session for good (the Zen mode).
pub(crate) fn chat_view_of(session: &str) -> String {
    format!("{CHAT_VIEW_ID}.{session}")
}

/// The chat that this view shows for good.
pub(crate) fn chat_of(view: &str) -> Option<&str> {
    view.strip_prefix(CHAT_VIEW_ID)?.strip_prefix('.')
}

/// HTML вью по viewId — отдаётся custom-протоколом `kamin://`.
/// (file:// и вставка строкой не годятся: предел в 2МБ и разбор адреса
/// на source-URI без authority; kamin → http://kamin.localhost — валидный.)
/// Вместе с HTML храним НОМЕР ВЕРСИИ: по нему отрисовка узнаёт «страница
/// сменилась», не копируя саму страницу.
/// Страница вью: HTML, ревизия и адрес документа (`webview_page::bootstrap`),
/// с которым эта ревизия отдаётся. Адрес входит в саму страницу: без него
/// документ отклоняет каждую доставку хоста.
type StagedPage = (String, u64, String);
static HTML_STORE: OnceLock<Mutex<HashMap<String, StagedPage>>> = OnceLock::new();

fn html_store() -> &'static Mutex<HashMap<String, StagedPage>> {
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
        .map(|(h, _, _)| h.clone());
    html.map(|h| {
        format!(
            "{}{}{h}",
            crate::host::webview_state::bootstrap(&key),
            crate::host::webview_page::bootstrap(&key)
        )
    })
}

/// Версия страницы вью: растёт с каждой новой. Дёшево — без копии страницы.
pub fn html_rev(view_id: &str) -> Option<u64> {
    html_store()
        .lock()
        .unwrap()
        .get(&crate::host::webview_owner::key(view_id))
        .map(|(_, r, _)| *r)
}

/// Есть ли загруженный HTML у вью (иначе карта показывает плейсхолдер).
pub fn has_html(view_id: &str) -> bool {
    html_store()
        .lock()
        .unwrap()
        .contains_key(&crate::host::webview_owner::key(view_id))
}

/// probe: выкинуть HTML вью из стора — панель снова уходит в ветку загрузки.
/// Нужно, чтобы снять кадр карточки терминальной ошибки.
pub fn drop_html(view_id: &str) {
    let key = crate::host::webview_owner::key(view_id);
    crate::web::forget_messages(view_id);
    crate::host::webview_page::forget(&key);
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

/// Retain only an explicitly resumable chat of this exact owner. Its HTML
/// includes a lineage created with the tabs and recovered with them. A cold
/// document has no target and an explicit reload changes the HTML.
pub(crate) fn resume_chat(owner: &str, html: &str, document: &str) -> bool {
    let id = super::webview_owner::view_id(owner);
    if (id != CHAT_VIEW_ID && chat_of(&id).is_none()) || !html.contains("<!-- kamin-chat:") {
        return false;
    }
    let target = super::webview_page::bootstrap(owner);
    if !can_resume(owner, html, &target) {
        return false;
    }
    // The same ordered pull lane as posts. This is a shell control envelope,
    // never data from postMessage. An absent renderer takes the normal load.
    let marker = serde_json::json!([{"resumeChat":true,"owner":owner,"document":document}]);
    if !crate::web::deliver(&id, owner, document, marker.to_string()) {
        return false;
    }
    if let Some((old, _, served)) = html_store().lock().unwrap().get_mut(owner)
        && old == html
    {
        *served = target;
        reload_set().lock().unwrap().remove(owner);
        return true;
    }
    false
}

fn can_resume(owner: &str, html: &str, target: &str) -> bool {
    html_store()
        .lock()
        .unwrap()
        .get(owner)
        .is_some_and(|(old, _, served)| old == html && !served.is_empty() && served != target)
}

/// Положить HTML вью в стор; вернуть URL для навигации.
pub fn stage_html(view_id: &str, html: String) -> String {
    let key = crate::host::webview_owner::key(view_id);
    let view_id = key.as_str();
    let reload = reload_set().lock().unwrap().remove(view_id);
    let target = crate::host::webview_page::bootstrap(view_id);
    {
        let mut store = html_store().lock().unwrap();
        // Тот же HTML — НЕ бампать rev: рост rev перезагружает iframe
        // (`ensure_html_view`), а повторную отдачу того же HTML экстеншен
        // делает на каждый повторный resolve. Живое вью с работающим
        // скриптом перегружать из-за идентичной страницы нельзя.
        // Но страница — это HTML вместе с адресом документа: страница прежнего
        // документа отклоняет все доставки нового. Новый адрес — новая страница.
        if !reload
            && let Some((old, _, served)) = store.get(view_id)
            && *old == html
            && *served == target
        {
            return view_url(&crate::host::webview_owner::view_id(view_id));
        }
        static REVISIONS: AtomicU64 = AtomicU64::new(1);
        let rev = REVISIONS.fetch_add(1, Ordering::Relaxed);
        store.insert(view_id.to_string(), (html, rev, target));
    }
    // Путь = РОВНО `/{view_id}`: бандл Customize определяет свой раздел из
    // `location.pathname`, снимая ведущий «/» и префикс `claudeBridgeCz`
    // (`CustomizeContentPanel.tsx:8-11`). С сегментом `/view/` регекс не
    // совпадал, раздел не распознавался и страница рисовала ПУСТОТУ.
    view_url(&crate::host::webview_owner::view_id(view_id))
}

/// Сигнал активности остаётся UI-событием; доставка принадлежит host.
pub(crate) fn inbound_activity(owner: &str, view_id: &str, msg: &Value) {
    if let Some(tx) = crate::host_link::event_tx() {
        let _ = tx.try_send(crate::host_link::ShellEvent::Term(TermEvent::WebviewAlive(
            owner.into(),
        )));
        if let Some(event) = bound_event(view_id, msg) {
            let _ = tx.try_send(event);
        }
    }
    eprintln!("[wv:inbound] {view_id}");
}

/// Keep the page's actual recipient across the IPC/UI boundary.
pub(crate) fn bound_event(view_id: &str, msg: &Value) -> Option<crate::host_link::ShellEvent> {
    if view_id != CHAT_VIEW_ID || msg.get("channel")?.as_str()? != "chat:bound" {
        return None;
    }
    let tab = msg.get("args")?.get(0)?.as_str()?;
    (!tab.is_empty()).then(|| crate::host_link::ShellEvent::ChatBound(tab.into()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A cached page from the previous run is staged before the host publishes
    /// its document. That page has no `__kaminTarget` and refuses every host
    /// delivery, so the host's identical HTML must still make a new revision.
    #[test]
    fn identical_html_with_a_newly_published_document_reloads_the_page() {
        let id = "chat-webview-cold-page-retarget";
        let key = crate::host::webview_owner::key(id);
        stage_html(id, "cached page".into());
        let cold = html_rev(id).unwrap();
        assert!(!stored_html(id).unwrap().contains("__kaminTarget"));

        crate::host::webview_page::publish(&key, "generation:1", Vec::new());
        stage_html(id, "cached page".into());
        let live = html_rev(id).unwrap();
        assert!(
            live > cold,
            "a page served without its document stayed loaded"
        );
        assert!(
            stored_html(id)
                .unwrap()
                .contains("\"document\":\"generation:1\"")
        );

        stage_html(id, "cached page".into());
        assert_eq!(
            html_rev(id),
            Some(live),
            "same page and document must not reload"
        );

        crate::host::webview_page::publish(&key, "generation:2", Vec::new());
        stage_html(id, "cached page".into());
        assert!(
            html_rev(id).unwrap() > live,
            "a new document kept the old address"
        );
        drop_html(id);
    }
}
