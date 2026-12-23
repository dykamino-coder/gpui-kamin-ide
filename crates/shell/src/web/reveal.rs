//! Что рисовать, когда спавшее вью снова на экране, пока нет свежего кадра.
//!
//! Последний кадр вью хранится всегда (`shared_texture.rs`, `frames.rs`), и до
//! первого нового рисовался он. Если за время сна страница что-то пропустила,
//! это картинка прошлого состояния. Обратное тоже неверно: страница, которой
//! ничего не слали, на сохранённом кадре такая, какая она есть, и фон вместо
//! него был бы миганием на ровном месте.
//!
//! Поэтому показ получает номер, а вью помнит, пропустило ли оно что-нибудь:
//! сообщение, доставленное спящему, сообщение, которое ему НЕ доставили
//! (extension host говорит об этом каналом `kamin:webview:outdated`), и смену
//! темы. Пропустившее вью рисуется фоном темы, пока страница не ответит этим
//! номером: она отвечает после двух своих `requestAnimationFrame`, то есть уже
//! узнав, что видима. Кадр, пришедший после ответа, свежий.
//!
//! Путь один для обоих видов кадров: ждут не кадр конкретного хранилища, а
//! номер. Граница ожидания нужна странице, которая не ответит вовсе (зависла,
//! перезагружается); её срабатывания считает журнал, норма ноль.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// Дольше этого фон не держим: лучше прежний кадр, чем пустая панель.
const LIMIT: Duration = Duration::from_millis(150);

#[derive(Default)]
struct Reveals {
    views: HashMap<String, View>,
    totals: Totals,
}

#[derive(Default)]
struct View {
    /// Пропустило что-то, пока его не было на экране.
    outdated: bool,
    waiting: Option<Waiting>,
}

struct Waiting {
    number: u64,
    since: Instant,
    /// Страница ответила: следующий кадр свежий.
    answered: bool,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
struct Totals {
    shown: u64,
    outdated: u64,
    expired: u64,
}

impl Reveals {
    fn outdated(&mut self, id: &str) {
        self.views.entry(id.to_string()).or_default().outdated = true;
    }

    /// Вью снова на экране. Номер, если его сохранённый кадр показывать нельзя.
    fn shown(&mut self, id: &str, now: Instant) -> Option<u64> {
        self.totals.shown += 1;
        let number = self.totals.shown;
        let view = self.views.get_mut(id)?;
        if !std::mem::take(&mut view.outdated) {
            return None;
        }
        self.totals.outdated += 1;
        view.waiting = Some(Waiting {
            number,
            since: now,
            answered: false,
        });
        Some(number)
    }

    /// Вью ушло с экрана, не дождавшись: пропущенное осталось пропущенным.
    fn hidden(&mut self, id: &str) {
        if let Some(view) = self.views.get_mut(id)
            && view.waiting.take().is_some()
        {
            view.outdated = true;
        }
    }

    /// Ответ страницы на показ `number`; ответ на прежний показ ничего не значит.
    fn answered(&mut self, id: &str, number: u64) -> bool {
        let waiting = self.views.get_mut(id).and_then(|v| v.waiting.as_mut());
        waiting
            .filter(|w| w.number == number)
            .is_some_and(|w| !std::mem::replace(&mut w.answered, true))
    }

    /// Пришёл кадр. Сколько его ждали, если он свежий и ожидание кончилось.
    fn frame(&mut self, id: &str, now: Instant) -> Option<Duration> {
        let view = self.views.get_mut(id)?;
        let done = view.waiting.take_if(|w| w.answered)?;
        Some(now.saturating_duration_since(done.since))
    }

    /// Граница ожидания показа `number`.
    fn expire(&mut self, id: &str, number: u64) -> bool {
        let Some(view) = self.views.get_mut(id) else {
            return false;
        };
        let expired = view.waiting.take_if(|w| w.number == number).is_some();
        self.totals.expired += u64::from(expired);
        expired
    }

    fn waits(&self, id: &str) -> bool {
        self.views.get(id).is_some_and(|v| v.waiting.is_some())
    }
}

static REVEALS: LazyLock<Mutex<Reveals>> = LazyLock::new(Default::default);

/// Вью пропустило сообщение или смену темы. Ничего не значит для вью на экране:
/// оно нарисует новое само.
pub(crate) fn outdated(id: &str) {
    if super::visibility::is_awake(id) {
        return;
    }
    if let Ok(mut reveals) = REVEALS.lock() {
        reveals.outdated(id);
    }
}

/// Сообщение доставлено спящему вью. Удержанная страница (Customize) рисует и
/// вне экрана: её последний кадр сообщение уже учёл.
pub(crate) fn posted(id: &str) {
    if !crate::host::webview_page::retained(id) {
        outdated(id);
    }
}

/// Вью разбужено: Chromium уже сказано, что оно видимо.
pub(super) fn shown(id: &str) {
    let number = REVEALS
        .lock()
        .ok()
        .and_then(|mut reveals| reveals.shown(id, Instant::now()));
    let Some(number) = number else { return };
    super::browsers::execute_script(id, &format!("window.__kaminShown?.({number})"));
    let id = id.to_string();
    smol::spawn(async move {
        smol::Timer::after(LIMIT).await;
        if REVEALS
            .lock()
            .is_ok_and(|mut reveals| reveals.expire(&id, number))
        {
            ended(&id, "limit", LIMIT);
        }
    })
    .detach();
}

pub(super) fn hidden(id: &str) {
    if let Ok(mut reveals) = REVEALS.lock() {
        reveals.hidden(id);
    }
}

/// Страница `id` ответила на показ. Статичная сама кадра не пришлёт, поэтому
/// его заказываем: он и будет свежим.
pub(super) fn answered(id: &str, number: u64) {
    let accepted = REVEALS
        .lock()
        .is_ok_and(|mut reveals| reveals.answered(id, number));
    if accepted {
        super::input::on_browser(id, |host| {
            use cef::ImplBrowserHost;
            host.invalidate(cef::PaintElementType::from(
                cef::sys::cef_paint_element_type_t::PET_VIEW,
            ));
        });
    }
}

/// Кадр страницы принят, из общей текстуры или из памяти.
pub(super) fn frame(id: &str) {
    let waited = REVEALS
        .lock()
        .ok()
        .and_then(|mut reveals| reveals.frame(id, Instant::now()));
    if let Some(waited) = waited {
        ended(id, "fresh", waited);
    }
}

/// Рисовать ли фон вместо сохранённого кадра.
pub(super) fn covers(id: &str) -> bool {
    REVEALS.lock().is_ok_and(|reveals| reveals.waits(id))
}

pub(super) fn forget(id: &str) {
    if let Ok(mut reveals) = REVEALS.lock() {
        reveals.views.remove(id);
    }
}

/// Ожидание кончилось: перерисовать панель и записать, чем и за сколько.
fn ended(id: &str, by: &str, waited: Duration) {
    super::repaint_requested();
    let totals = REVEALS.lock().map(|r| r.totals).unwrap_or_default();
    super::diag_sink::emit_line(format!(
        "[reveal] view={id:?} by={by} ms={} shown={} outdated={} expired={}",
        waited.as_millis(),
        totals.shown,
        totals.outdated,
        totals.expired
    ));
}

#[cfg(test)]
#[path = "reveal_tests.rs"]
mod tests;
