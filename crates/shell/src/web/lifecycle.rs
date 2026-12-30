//! Владелец жизненного цикла: видимость и ревизия управляют экземпляром renderer.
use super::*;
/// Когда вью пропало из раскладки (для отсрочки выгрузки).
static HIDDEN_AT: LazyLock<Mutex<std::collections::HashMap<String, std::time::Instant>>> =
    LazyLock::new(|| Mutex::new(std::collections::HashMap::new()));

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
        if visible.contains(&id) {
            if let Ok(mut m) = HIDDEN_AT.lock() {
                m.remove(&id);
            }
            continue;
        }
        if retained.contains(&id) {
            continue;
        }
        let expired = {
            let Ok(mut m) = HIDDEN_AT.lock() else {
                continue;
            };
            let deadline = *m.entry(id.clone()).or_insert(now) + HIDDEN_TTL;
            if deadline > now {
                respawn::REAP.at(deadline);
            }
            now >= deadline
        };
        if expired {
            respawn::REAP.at(now + std::time::Duration::from_secs(1));
            if handoff::pending(&id) {
                continue;
            }
            browsers::close_if(&id.clone(), move || {
                let (visible, retained) = visibility::reap_sets();
                if visible.contains(&id) || retained.contains(&id) {
                    return false;
                }
                println!(
                    "[cef] вью {id} скрыт дольше {}s — выгружаю renderer",
                    HIDDEN_TTL.as_secs()
                );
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
        open(id, &url, w.round() as i32, h.round() as i32, scale);
        // Вью поднялось (первый показ или возврат после reap) — сообщаем
        // exthost, иначе он считает его скрытым и не шлёт посты.
        visibility::notify_view_state(id, true);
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
}
