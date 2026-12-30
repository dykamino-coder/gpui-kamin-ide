//! Размер кадра, который просим у CEF, и когда кадр «не того размера».
//!
//! Под драгом ручки размер для CEF квантуется вверх до шага: каждый
//! `was_resized` — полная перевёрстка страницы. Отрисовка панели при этом
//! сверяет пришедшую текстуру с размером и при расхождении подталкивает CEF
//! (`browser_size::nudge`: `was_resized` + `invalidate`). Сверка шла с ТОЧНЫМ
//! размером панели — квантованный кадр законно шире, расхождение видно на
//! каждом кадре окна, и nudge на каждом кадре заставлял оба вью
//! перерисовываться с частотой окна весь драг: ~119 кадров CEF/с против
//! ~48 после правки (замер драга). Поэтому шаг, запрошенный
//! размер и решение о подталкивании живут здесь вместе: сверяем с тем, что
//! попросили, и не трогаем запрос, который ещё в пути.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

/// Шаг квантования размера ПОД ДРАГОМ ручки. Слали ~30 команд/с, и каждая
/// ОТМЕНЯЛА незавершённую перевёрстку: CEF не «не успевал», он бесконечно
/// начинал заново, а кадры приходили чужого размера. С квантованием за драг
/// уходит 3-4 команды, и каждая доводится до конца.
const DRAG_STEP_PX: i32 = 32;

/// Сколько ждём кадр нового размера после `was_resized`, прежде чем считать
/// запрос потерянным. Перевёрстка страницы — десятки мс.
const IN_FLIGHT: Duration = Duration::from_millis(120);

/// Расхождение текстуры с запрошенным размером, которое не считается.
const SLACK_PX: i32 = 2;

/// Размер для CEF: под драгом — вверх до шага (кадр не меньше панели),
/// иначе точный; точный уходит и по отпусканию ручки.
pub(crate) fn for_drag(width: i32, height: i32) -> (i32, i32) {
    if crate::drag_flag::is_dragging() {
        (quantize(width), quantize(height))
    } else {
        (width, height)
    }
}

fn quantize(v: i32) -> i32 {
    ((v + DRAG_STEP_PX - 1) / DRAG_STEP_PX) * DRAG_STEP_PX
}

/// Текстура вью не того размера, что у CEF попросили. `exact` — точный
/// размер панели в физических px: он же запрос до первого `resize`.
pub(crate) fn mismatch(id: &str, texture: (i32, i32), exact: (i32, i32), scale: f32) -> bool {
    differs(texture, asked_px(id, exact, scale))
}

/// Запрошенный у CEF размер в физических px.
fn asked_px(id: &str, exact: (i32, i32), scale: f32) -> (i32, i32) {
    super::browsers::wanted_size(id).map_or(exact, |(w, h)| {
        (
            (w as f32 * scale).round() as i32,
            (h as f32 * scale).round() as i32,
        )
    })
}

/// Текстура не того размера, что попросили.
fn differs(texture: (i32, i32), asked: (i32, i32)) -> bool {
    (texture.0 - asked.0).abs() > SLACK_PX || (texture.1 - asked.1).abs() > SLACK_PX
}

/// Чем ещё раз просить кадр. Каждый следующий шаг — на случай, если прежний
/// CEF проглотил.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Step {
    /// Повторить размер.
    Ask,
    /// «Танец на 1px»: размер меньше на пиксель и сразу настоящий. Прежний
    /// считается уже применённым, и без разницы вёрстка не начнётся
    /// (cefsharp#4953).
    Shrink,
    /// Уведомить об экране: CEF заводит странице новую поверхность, даже когда
    /// ждёт кадр, который не придёт никогда, и потому не слушает размеров.
    Renew,
}

/// Погоня за кадром нужного размера: от первого расхождения до его прихода.
#[derive(Default)]
struct Chase {
    since: Option<Instant>,
    /// Последняя просьба.
    asked: Option<Instant>,
    tries: u32,
    /// На когда уже заказан кадр окна, чтобы сверить снова.
    look: Option<Instant>,
}

/// Реже этого не просим и вью, которое не отвечает вовсе.
const LONGEST: Duration = Duration::from_secs(2);

impl Chase {
    /// Кадр не того размера. `sent` — когда ушёл сам размер. Шаг, если пора;
    /// иначе — через сколько сверить снова, когда этого ещё никто не заказал.
    fn mismatched(
        &mut self,
        sent: Option<Instant>,
        now: Instant,
    ) -> (Option<Step>, Option<Duration>) {
        self.since.get_or_insert(now);
        let wait = (IN_FLIGHT * 2u32.pow(self.tries.min(6))).min(LONGEST);
        let due = self.asked.max(sent).map(|at| at + wait);
        let step = due.is_none_or(|due| due <= now).then(|| {
            self.asked = Some(now);
            self.tries += 1;
            self.look = None;
            match self.tries {
                1 => Step::Ask,
                2 => Step::Shrink,
                _ => Step::Renew,
            }
        });
        let due = if step.is_some() {
            now + (IN_FLIGHT * 2u32.pow(self.tries.min(6))).min(LONGEST)
        } else {
            due.unwrap_or(now)
        };
        let ordered = self.look.is_some_and(|look| look > now && look <= due);
        if ordered {
            return (step, None);
        }
        self.look = Some(due);
        (step, Some(due - now))
    }
}

static CHASES: LazyLock<Mutex<HashMap<String, Chase>>> = LazyLock::new(Default::default);

/// Кадр вью не того размера, что просили: попросить ещё раз, если пора.
///
/// Пока запрос в пути, кадр нужного размера ещё едет. Сверка повторится и без
/// мыши и клавиш: статичная страница кадров не шлёт, окну рисовать нечего, и
/// без заказа растянутая картинка оставалась бы навсегда.
pub(crate) fn chase(id: &str) {
    let pending = super::browsers::resize_pending(id);
    if pending.is_some_and(|(dirty, _)| dirty) {
        return; // размер ещё не ушёл: кадр окна для этого уже заказан
    }
    let Ok(mut chases) = CHASES.lock() else {
        return;
    };
    let chase = chases.entry(id.to_owned()).or_default();
    let (step, look) = chase.mismatched(pending.map(|(_, sent)| sent), Instant::now());
    let tries = chase.tries;
    drop(chases);
    if let Some(step) = step {
        // Первая просьба обычна при растягивании, а молчащее вью просим без конца.
        if (2..=4).contains(&tries) {
            println!("[size] view={id} asked again by={step:?} tries={tries}");
        }
        super::browser_size::nudge(id, step);
    }
    if let Some(wait) = look {
        super::input::run_on_cef_after(wait, super::repaint_requested);
    }
}

/// Кадр нужного размера пришёл (или вью закрыто). Долгую погоню называем в
/// журнале: по ней видно, какая просьба помогла.
pub(crate) fn settled(id: &str) {
    let chase = CHASES.lock().ok().and_then(|mut chases| chases.remove(id));
    if let Some(Chase {
        since: Some(since),
        tries,
        ..
    }) = chase
        && tries > 1
    {
        let took = since.elapsed().as_millis();
        println!("[size] view={id} settled tries={tries} ms={took}");
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drag_size_rounds_up_to_the_step() {
        assert_eq!(quantize(1), 32);
        assert_eq!(quantize(32), 32);
        assert_eq!(quantize(33), 64);
        assert_eq!(quantize(457), 480);
    }

    #[test]
    fn a_quantized_texture_matches_what_was_asked() {
        // Панель 457 px, попросили 480: кадр 480 — не «потерянный запрос».
        assert!(!differs((480, 746), (480, 746)));
        assert!(!differs((482, 744), (480, 746)));
        assert!(differs((457, 746), (480, 746)));
    }

    #[test]
    fn a_lost_frame_is_asked_for_again_each_time_in_a_stronger_way() {
        let start = Instant::now();
        let at = |ms| start + Duration::from_millis(ms);
        let mut chase = Chase::default();
        let sent = Some(start);
        // On its way: nothing is asked, and one look is ordered, not one a frame.
        assert_eq!(
            chase.mismatched(sent, at(10)),
            (None, Some(Duration::from_millis(110)))
        );
        assert_eq!(chase.mismatched(sent, at(26)), (None, None));
        let mut now = 120;
        let steps: Vec<_> = (0..4)
            .map(|_| {
                let (step, wait) = chase.mismatched(sent, at(now));
                now += wait.expect("the next look is ordered").as_millis() as u64;
                step
            })
            .collect();
        assert_eq!(
            steps,
            [Step::Ask, Step::Shrink, Step::Renew, Step::Renew].map(Some)
        );
        assert!(now < 4_000, "{now}");
    }

    #[test]
    fn a_page_that_never_answers_costs_a_frame_every_two_seconds() {
        let start = Instant::now();
        let mut chase = Chase::default();
        let (mut now, mut looks) = (start, 0);
        while now < start + Duration::from_secs(60) {
            now += chase.mismatched(None, now).1.expect("a look");
            looks += 1;
        }
        assert!(looks < 40, "{looks}");
    }
}
