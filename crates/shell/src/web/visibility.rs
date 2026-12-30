//! Кто из вью сейчас на экране — и знают ли об этом Chromium и exthost.
//!
//! Раскладка решает состав видимых на каждом кадре (`RootView::sync_panels`),
//! а здесь он превращается в два внешних сигнала.
//!
//! **Chromium.** Offscreen-браузер рисует, пока ему не сказали обратное. Мы
//! говорили `was_hidden(0)` один раз при создании и больше к теме не
//! возвращались — поэтому вью, ушедшее с экрана, продолжало рисовать на полной
//! частоте и не тротлило свои таймеры и анимации. Полевой лог показывал это
//! прямо: блок в 300 секунд, где Chromium слал 56 кадров в секунду при НУЛЕ
//! кадров окна, и зонд из самой страницы, отвечавший `visibilityState=visible`
//! для панели, которой на экране не было. Дороже всего это обходилось чату: он
//! в `NEVER_REAP`, то есть не выгружается никогда, и скрытым жил вечно.
//!
//! **exthost.** Канал `kamin:webview:viewState` он ПРИНИМАЛ, но никто не слал
//! (кроме выгрузки): вью считалось вечно видимым, посты копились в очередь
//! невидимого iframe, а его `resolvedHtml` (~1,6 МБ на вью) держался до
//! dispose, которого после reap не бывает.
//!
//! **Про асимметрию.** Будим СРАЗУ, усыпляем через тик насоса. Состав видимых
//! пересчитывается на каждое событие и на отдельных кадрах «дребезжит» (тул ещё
//! не доехал в реестр); мгновенное усыпление на таком дребезге останавливало бы
//! рендер живой панели, а секунда лишнего рисования не стоит ничего. Опоздать с
//! пробуждением, наоборот, значит показать пользователю застывшую картинку.

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

use cef::*;

/// Состав видимых и состав усыплённых — ПОД ОДНИМ замком.
///
/// Раздельные мьютексы давали гонку: тик насоса успевал прочитать «вью скрыто»,
/// UI-поток между этим и записью показывал вью (будить было нечего — усыпить
/// ещё не успели), а тик следом усыплял уже видимое. Пробуждения больше не
/// случалось — вью в составе видимых, менять нечего, — и панель оставалась
/// застывшей до следующего скрытия.
#[derive(Default)]
struct Views {
    /// На экране по решению раскладки.
    visible: HashSet<String>,
    /// Customize сохраняет тёплые панели, но не оставляет их видимыми.
    retained: HashSet<String>,
    /// Кому уже сказали «ты скрыт». Отдельно от `visible`, потому что
    /// усыпление отложено на тик: состав видимых меняется чаще, чем мы
    /// беспокоим CEF.
    asleep: HashSet<String>,
    /// Окно свёрнуто: его кадров никто не увидит, спят все вью.
    window_hidden: bool,
}

static VIEWS: LazyLock<Mutex<Views>> = LazyLock::new(|| Mutex::new(Views::default()));

/// Сообщить, какие вью сейчас видимы. Зовётся после каждого события.
pub fn mark_visible(ids: Vec<String>, retained: Vec<String>) {
    let next: HashSet<String> = ids.into_iter().collect();
    let Ok(mut views) = VIEWS.lock() else {
        return;
    };
    let appeared: Vec<String> = next.difference(&views.visible).cloned().collect();
    let retained = retained.into_iter().collect();
    if views.visible != next || views.retained != retained {
        super::respawn::VIEWS.changed();
    }
    views.visible = next;
    views.retained = retained;
    wake(&mut views, appeared);
}

/// Согласованный snapshot для eviction; оба множества меняются под одним замком.
pub(crate) fn reap_sets() -> (HashSet<String>, HashSet<String>) {
    VIEWS
        .lock()
        .map(|v| (v.visible.clone(), v.retained.clone()))
        .unwrap_or_default()
}

/// Копия множества видимых — для выгрузки и ватчдога (`web::reap_hidden`,
/// `web::respawn::tick`).
pub(crate) fn visible_set() -> HashSet<String> {
    VIEWS.lock().map(|v| v.visible.clone()).unwrap_or_default()
}

/// Не усыплено ли вью: на экране оно или ещё не успело уйти с него (усыпление
/// отложено на тик, см. «про асимметрию»). Для попадания клика это устойчивее
/// состава видимых, который дребезжит между кадрами.
pub(crate) fn is_awake(id: &str) -> bool {
    VIEWS.lock().is_ok_and(|v| !v.asleep.contains(id))
}

/// На экране ли вью прямо сейчас.
pub(crate) fn is_visible(id: &str) -> bool {
    VIEWS.lock().is_ok_and(|v| v.visible.contains(id))
}

impl Views {
    // До первого тика sleep_hidden панель ещё не усыплена. Если скрыть её
    // раньше, wake не найдёт её в asleep и первый кадр так и не придёт.
    fn start_hidden(&mut self, id: &str, retained: bool) -> bool {
        if self.window_hidden && self.visible.contains(id) {
            self.asleep.insert(id.to_owned());
            return true;
        }
        !retained && self.asleep.contains(id)
    }
}

pub(crate) fn hidden_flag(id: &str) -> ::std::os::raw::c_int {
    let retained = crate::host::webview_page::retained(id);
    VIEWS.lock().is_ok_and(|mut v| v.start_hidden(id, retained)) as _
}

pub(super) fn sleeping() -> HashSet<String> {
    VIEWS.lock().map(|v| v.asleep.clone()).unwrap_or_default()
}

#[cfg(test)]
#[path = "visibility_start_tests.rs"]
mod start_tests;

/// Окно свернули или развернули (`WindowVisibility` GPUI).
///
/// Свёрнутое окно для Chromium — то же, что скрытая вкладка: без
/// `was_hidden(1)` страницы продолжали слать кадры (каретка, анимации) в окно,
/// которое их не покажет. Будим сразу, как в `mark_visible`; exthost о
/// свёртывании не сообщаем — для расширения панель по-прежнему открыта.
pub(crate) fn set_window_shown(shown: bool) {
    let ids = super::browsers::ids();
    let Ok(mut views) = VIEWS.lock() else {
        return;
    };
    if views.window_hidden != shown {
        return;
    }
    views.window_hidden = !shown;
    super::respawn::VIEWS.changed();
    // Невидимые по раскладке усыпляет `sleep_hidden` (с сообщением exthost);
    // здесь — только показанные раскладкой.
    let laid_out: Vec<String> = ids
        .into_iter()
        .filter(|id| views.visible.contains(id))
        .collect();
    for id in laid_out {
        if !shown && views.asleep.insert(id.clone()) {
            set_hidden(&id, true);
        } else if shown && views.asleep.remove(&id) {
            set_hidden(&id, false);
        }
    }
}

/// Усыпить всё, что ушло с экрана. Зовётся раз в секунду из насоса — задержка
/// здесь намеренная, см. «про асимметрию» в шапке модуля.
pub(crate) fn sleep_hidden() {
    // Список браузеров берём ДО своего замка: два чужих замка разом — верный
    // способ однажды получить взаимную блокировку.
    let ids = super::browsers::ids();
    let mut fell_asleep = Vec::new();
    {
        let Ok(mut views) = VIEWS.lock() else {
            return;
        };
        for id in ids {
            // `insert` вернёт false, если это вью уже усыплено: повторять
            // нечего, а канал exthost не должен получать одно и то же каждую
            // секунду, пока панель закрыта.
            if views.visible.contains(&id) || !views.asleep.insert(id.clone()) {
                continue;
            }
            put_to_sleep(&id);
            fell_asleep.push(id);
        }
    }
    // Фокус — после замка: у него свой замок, два разом не берём.
    for id in fell_asleep {
        super::focus::release_hidden(&id);
    }
}

/// Сказать уснувшему вью и exthost, что оно скрыто.
fn put_to_sleep(id: &str) {
    if !crate::host::webview_page::retained(id) {
        set_hidden(id, true);
    }
    if crate::host::webview_page::editor_owner(id).is_none() {
        notify_view_state(id, false);
    }
}

/// Разбудить вью, вернувшиеся на экран.
///
/// Зовётся С захваченным замком, и это намеренно: `set_hidden` не ходит в CEF
/// синхронно, а ставит задачу в очередь его потока. Отпусти мы замок раньше —
/// «усыпить» и «разбудить» могли бы встать в эту очередь в обратном порядке.
fn wake(views: &mut Views, appeared: Vec<String>) {
    for id in appeared {
        // Будим только то, что действительно спало: при первом показе будить
        // нечего, а лишний `was_resized` заставил бы Chromium перевёрстывать
        // страницу впустую.
        // Свёрнутое окно: появившееся вью спит и проснётся с окном
        // (`set_window_shown`).
        if views.window_hidden {
            if views.asleep.insert(id.clone()) {
                set_hidden(&id, true);
            }
        } else if views.asleep.remove(&id) {
            set_hidden(&id, false);
        }
        if crate::host::webview_page::editor_owner(&id).is_none() {
            notify_view_state(&id, true);
        }
    }
}

/// Сказать браузеру вью, скрыт он или показан.
///
/// Разбуженному мало снять флаг: на статичной странице Chromium сам кадра не
/// шлёт, и панель осталась бы с картинкой, застывшей в момент скрытия. Поэтому
/// показ сопровождаем тем же дуплетом, что и `browser_size::nudge` — заодно и
/// размер мог поменяться, пока вью спало.
fn set_hidden(id: &str, hidden: bool) {
    let view = id.to_owned();
    super::input::on_browser(id, move |host| {
        host.was_hidden(if hidden { 1 } else { 0 });
        if !hidden {
            super::browser_size::tell(&view, host);
            host.invalidate(PaintElementType::from(
                cef::sys::cef_paint_element_type_t::PET_VIEW,
            ));
        }
    });
}

/// Сообщить exthost, что вью скрыто/показано (`kamin:webview:viewState`).
pub(crate) fn notify_view_state(id: &str, visible: bool) {
    // Редакторские панели получают active/visible/column только от модели групп.
    if crate::host::webview_page::editor_owner(id).is_some() {
        return;
    }
    if let Some(c) = crate::host_link::client() {
        c.send(
            "kamin:webview:viewState",
            vec![
                serde_json::json!(id),
                serde_json::json!(visible), // active
                serde_json::json!(visible),
            ],
        );
    }
}
