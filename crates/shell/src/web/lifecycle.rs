//! Владелец жизненного цикла: видимость и ревизия управляют экземпляром renderer.
use super::*;
/// Когда вью пропало из раскладки (для отсрочки выгрузки).
// None: this hidden interval already had its eviction attempt. A silent page keeps
// its state until reveal or explicit close, without a recurring handoff timer.
type Hidden = std::collections::HashMap<String, Option<std::time::Instant>>;
static HIDDEN_AT: LazyLock<Mutex<Hidden>> = LazyLock::new(Default::default);

/// Сколько скрытое вью живёт до выгрузки. Достаточно, чтобы щёлканье по тулам
/// туда-обратно не убивало renderer, и мало, чтобы память возвращалась.
const HIDDEN_TTL: std::time::Duration = std::time::Duration::from_secs(20);

/// Чат никогда не выгружаем: его холодный подъём — самый дорогой (реплей
/// всей переписки) и самый заметный («чат перезагрузился»). Память чата
/// оправдана всегда — это главная поверхность приложения.
const NEVER_REAP: &[&str] = &["claudeBridgeChat"];

/// Выгрузить браузеры вью, скрытых дольше [`HIDDEN_TTL`]: их renderer-процессы
/// держат десятки МБ на состояние, которое всё равно пересобирается при
/// возврате (страница поднимается из HTML-стора и сама дозапрашивает данные —
/// тот же путь, что при первом открытии). Зовётся раз в секунду из насоса.
pub(crate) fn reap_hidden() {
    let (visible, retained) = visibility::reap_sets();
    let now = std::time::Instant::now();
    reap_hidden_at(browsers::reapable(), &visible, &retained, now);
}

pub(super) fn reap_hidden_at(
    ids: Vec<String>,
    visible: &std::collections::HashSet<String>,
    retained: &std::collections::HashSet<String>,
    now: std::time::Instant,
) {
    for id in ids {
        if NEVER_REAP.contains(&id.as_str()) {
            continue;
        }
        if visible.contains(&id) || retained.contains(&id) {
            if let Ok(mut m) = HIDDEN_AT.lock() {
                m.remove(&id);
            }
            continue;
        }
        let expired = {
            let Ok(mut m) = HIDDEN_AT.lock() else {
                continue;
            };
            // Zen already retains a row behind the reader. A second grace
            // here would allow a fast scroll to fill memory with every page.
            let deadline = if crate::host::webview_documents::chat_of(&id).is_some() {
                now
            } else {
                now + HIDDEN_TTL
            };
            let attempt = m.entry(id.clone()).or_insert(Some(deadline));
            let Some(deadline) = *attempt else { continue };
            if deadline > now {
                respawn::REAP.at(deadline);
                continue;
            }
            *attempt = None;
            !handoff::pending(&id)
        };
        if expired {
            browsers::close_if(&id.clone(), move || {
                let (visible, retained) = visibility::reap_sets();
                if visible.contains(&id) || retained.contains(&id) {
                    return false;
                }
                println!("[cef] suspending hidden renderer {id}");
                HIDDEN_AT.lock().unwrap().remove(&id);
                visibility::notify_view_state(&id, false);
                true
            });
        }
    }
}

/// Поднять вью моста и отдать ему свежий HTML.
///
/// Зовётся из отрисовки: браузер заводится один раз, а HTML переливается,
/// когда стор моста его обновил — так несколько вью одной сессии показывают
/// одно и то же, а переход на другую сессию просто меняет содержимое.
pub fn ensure_html_view(view_id: &str) {
    let id = view_id;
    // Грузим НЕ `data:`-ссылкой: страницы моста бывают в мегабайты, а ссылка
    // раздувает их и ломает относительные пути. HTML отдаёт наш обработчик
    // схемы по адресу `kamin.localhost/<id>` (`web/scheme.rs`).
    let url = crate::host::webview_documents::view_url(id);
    if !browsers::exists(id) {
        // Поднимаем СРАЗУ в последнем известном размере вью и с текущим
        // scale: жёсткие 800×600@1.0 гарантировали, что первые кадры придут
        // чужого размера — и `element` рисовал их растянутыми (`big_mismatch`).
        // Это же било по возврату вью после `reap_hidden` (RDP: «недорастянутая
        // текстура»). Нет прошлого размера (самый первый показ) — прежний
        // дефолт, его тут же поправит первый prepaint.
        let (w, h) = element::last_size(id).unwrap_or((800.0, 600.0));
        let scale = browsers::scale_of(id);
        let scale = if scale > 0.1 { scale } else { 1.0 };
        // Redraws while creation is pending must not flood the host with
        // duplicate visibility messages.
        if browsers::open(id, &url, w.round() as i32, h.round() as i32, scale) {
            visibility::notify_view_state(id, true);
        }
        return;
    }
    // Стор обновился — перечитываем ту же страницу: обработчик схемы отдаст
    // свежий HTML. Так несколько вью одной сессии показывают одно и то же, а
    // переход на другую сессию просто меняет содержимое.
    if browsers::changed(id) {
        let (w, h) = element::last_size(id).unwrap_or((800.0, 600.0));
        // A sub-100% interface on a 96 DPI display has a valid scale below one.
        let scale = browsers::scale_of(id);
        let id = id.to_string();
        browsers::close_then(&id.clone(), move || {
            browsers::open(&id, &url, w.round() as i32, h.round() as i32, scale);
        });
    }
}

pub(super) fn forget(id: &str) {
    HIDDEN_AT.lock().unwrap().remove(id);
    page_head::foot::forget(id);
    outdated::forget(id);
}
