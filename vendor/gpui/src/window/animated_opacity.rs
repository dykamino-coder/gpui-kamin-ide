//! KaminIDE patch: Живая прозрачность хостового слоя: часы и траектория отделены от записи документа.

use crate::{AnimationElapsedTime, App};
use std::{
    cell::RefCell,
    rc::Rc,
    time::{Duration, Instant},
};

/// Прозрачность удерживаемого хостового слоя, обновляемая без покраски его владельца.
#[derive(Clone)]
pub struct AnimatedOpacity(Rc<RefCell<Motion>>);

struct Motion {
    origin: Instant,
    from: f32,
    target: f32,
    since: Duration,
    duration: Duration,
}

impl Motion {
    fn now(&self, cx: &App) -> Duration {
        cx.try_global::<AnimationElapsedTime>()
            .map_or_else(|| self.origin.elapsed(), |t| t.0)
    }

    fn sample(&self, now: Duration) -> (f32, bool) {
        let elapsed = now.saturating_sub(self.since);
        if self.duration.is_zero() || elapsed >= self.duration || self.from == self.target {
            return (self.target, false);
        }
        let t = elapsed.as_secs_f32() / self.duration.as_secs_f32();
        (
            self.from + (self.target - self.from) * t * t * (3.0 - 2.0 * t),
            true,
        )
    }

    fn retarget(&mut self, target: f32, duration: Duration, now: Duration) {
        if self.target == target {
            return;
        }
        self.from = self.sample(now).0;
        self.target = target;
        self.since = now;
        self.duration = duration;
    }
}

impl AnimatedOpacity {
    /// Постоянное начальное значение; создание само по себе не планирует кадр.
    pub fn new(value: f32) -> Self {
        Self(Rc::new(RefCell::new(Motion {
            origin: Instant::now(),
            from: value,
            target: value,
            since: Duration::ZERO,
            duration: Duration::ZERO,
        })))
    }

    /// Новая цель с непрерывным разворотом текущего перехода.
    pub fn animate_to(&self, target: f32, duration: Duration, cx: &App) {
        let mut motion = self.0.borrow_mut();
        let now = motion.now(cx);
        motion.retarget(target, duration, now);
    }

    /// Текущая цель, в том числе ещё не достигнутая.
    pub fn target(&self) -> f32 {
        self.0.borrow().target
    }

    pub(super) fn sample(&self, cx: &App) -> (f32, bool) {
        let motion = self.0.borrow();
        if cx.reduce_motion() {
            (motion.target, false)
        } else {
            motion.sample(motion.now(cx))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fade_reverses_continuously_and_stops_at_its_target() {
        let opacity = AnimatedOpacity::new(0.45);
        let mut motion = opacity.0.borrow_mut();
        let ms = Duration::from_millis;
        assert_eq!(motion.sample(ms(0)), (0.45, false));
        motion.retarget(0.7, ms(120), ms(0));
        let midpoint = motion.sample(ms(60));
        assert!((midpoint.0 - 0.575).abs() < 0.001 && midpoint.1);
        motion.retarget(0.45, ms(120), ms(60));
        assert_eq!(motion.sample(ms(60)), midpoint);
        assert_eq!(motion.sample(ms(180)), (0.45, false));
        motion.retarget(1., ms(120), ms(180));
        assert_eq!(motion.sample(ms(300)), (1., false));
        motion.retarget(0.7, ms(120), ms(300));
        assert_eq!(motion.sample(ms(420)), (0.7, false));
    }
}
