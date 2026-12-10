//! Шторка переключения: deadline и fade не зависят от декоративной анимации.

/// Что шторка переключения чата показывает в этом кадре.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum CoverFrame {
    /// Шторки нет: грейс, подтверждение внутри грейса или фейд закончен.
    Hidden,
    /// Шторка с этой непрозрачностью.
    Shown(f32),
    /// Срок вышел без подтверждения: ошибка с повтором (H06).
    Failed,
}

/// Шаг шторки переключения чата за кадр.
///
/// Срок INC-2026-0005 сохраняется: шторка не висит дольше `timeout_ms`.
/// Раньше по сроку она молча гасла, открывая содержимое, которое чат так и не
/// подтвердил, — прежнюю сессию под новой подсветкой. Теперь по сроку
/// показывается ошибка с повтором; запоздавшее подтверждение снимает её тем
/// же фейдом, что и подтверждение вовремя. Состояние ошибки выводится из
/// отметок, а не пишется в них, поэтому оно одинаково на каждом кадре.
pub(super) fn cover_step(
    cover: Option<(std::time::Instant, Option<std::time::Instant>)>,
    timeout_ms: u128,
    grace_ms: u128,
    fade_ms: f32,
) -> CoverFrame {
    let Some((started, cleared)) = cover else {
        return CoverFrame::Hidden;
    };
    match cleared {
        None if started.elapsed().as_millis() >= timeout_ms => CoverFrame::Failed,
        None if started.elapsed().as_millis() < grace_ms => CoverFrame::Hidden,
        None => CoverFrame::Shown(1.0),
        // Подтвердилось внутри грейса — шторки не было, гаснуть нечему.
        Some(t) if t.duration_since(started).as_millis() < grace_ms => CoverFrame::Hidden,
        Some(t) => {
            let k = t.elapsed().as_millis() as f32 / fade_ms;
            if k < 1.0 {
                CoverFrame::Shown(1.0 - k)
            } else {
                CoverFrame::Hidden
            }
        }
    }
}

#[cfg(test)]
mod cover_tests {
    use super::CoverFrame;
    use std::time::{Duration, Instant};

    const TIMEOUT: u128 = 2500;
    const GRACE: u128 = 250;
    const FADE: f32 = 140.0;

    fn step(cover: Option<(Instant, Option<Instant>)>) -> CoverFrame {
        super::cover_step(cover, TIMEOUT, GRACE, FADE)
    }

    #[test]
    fn host_audit_h06_the_deadline_shows_an_error_with_retry_not_the_old_chat() {
        // Подтверждения готовности не было, срок давно прошёл.
        let cover = Some((Instant::now() - Duration::from_millis(3000), None));
        assert_eq!(step(cover), CoverFrame::Failed);
        std::thread::sleep(Duration::from_millis(30));
        assert_eq!(
            step(cover),
            CoverFrame::Failed,
            "the error must not fade away"
        );
    }

    #[test]
    fn до_срока_без_подтверждения_шторка_непрозрачна() {
        let cover = Some((Instant::now() - Duration::from_millis(1000), None));
        assert_eq!(step(cover), CoverFrame::Shown(1.0));
    }

    #[test]
    fn запоздавшее_подтверждение_снимает_ошибку_фейдом() {
        let started = Instant::now() - Duration::from_millis(4000);
        let cover = Some((started, Some(Instant::now() - Duration::from_millis(70))));
        let CoverFrame::Shown(opacity) = step(cover) else {
            panic!("на середине фейда шторка ещё видна");
        };
        assert!(
            opacity > 0.0 && opacity < 1.0,
            "прозрачность вне диапазона: {opacity}"
        );
        let cover = Some((started, Some(Instant::now() - Duration::from_millis(500))));
        assert_eq!(step(cover), CoverFrame::Hidden);
    }

    #[test]
    fn подтверждение_внутри_грейса_шторку_не_показывает() {
        let started = Instant::now();
        let cover = Some((started, Some(started + Duration::from_millis(100))));
        assert_eq!(step(cover), CoverFrame::Hidden);
    }

    #[test]
    fn host_audit_retry_cover_shows_at_once_and_fades_on_a_quick_confirmation() {
        // Повтор из ошибки: шторка уже на экране, грейс 0 — сразу непрозрачна,
        // а подтверждение в первые миллисекунды гасит её фейдом, а не скрывает.
        let started = Instant::now();
        assert_eq!(
            super::cover_step(Some((started, None)), TIMEOUT, 0, FADE),
            CoverFrame::Shown(1.0)
        );
        let cleared = Some((started, Some(Instant::now())));
        assert!(matches!(
            super::cover_step(cleared, TIMEOUT, 0, FADE),
            CoverFrame::Shown(opacity) if opacity > 0.5
        ));
    }

    #[test]
    fn внутри_грейса_без_подтверждения_шторки_ещё_нет() {
        assert_eq!(step(Some((Instant::now(), None))), CoverFrame::Hidden);
    }
}
