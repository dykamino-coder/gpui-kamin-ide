//! A geometry request owns every notification until its target, cancellation or deadline.

use crate::origin::ActionStart;
use std::time::Duration;

pub struct ResizeRequest {
    target: Target,
    start: ActionStart,
}

impl ResizeRequest {
    #[cfg(test)]
    pub fn new(target: (f32, f32), start: ActionStart) -> Self {
        Self::target(Target::Size(target), start)
    }

    pub fn target(target: Target, start: ActionStart) -> Self {
        Self { target, start }
    }
}

#[derive(Clone, Copy)]
pub enum Target {
    Size((f32, f32)),
    Maximized(bool),
    Fullscreen(bool),
}

/// Replacing a request explicitly supersedes its owner, even before it expires.
pub fn replace(request: &mut Option<ResizeRequest>, target: Target, start: ActionStart) {
    *request = Some(ResizeRequest::target(target, start));
}

#[cfg(test)]
pub fn observe(
    request: &mut Option<ResizeRequest>,
    geometry: (f32, f32, f32),
    observed: ActionStart,
) -> ActionStart {
    observe_state(request, geometry, false, false, observed)
}

pub fn observe_state(
    request: &mut Option<ResizeRequest>,
    geometry: (f32, f32, f32),
    maximized: bool,
    fullscreen: bool,
    observed: ActionStart,
) -> ActionStart {
    let Some(pending) = request.as_ref() else {
        return observed;
    };
    if observed.at.saturating_duration_since(pending.start.at) > Duration::from_secs(2) {
        *request = None;
        return observed;
    }
    let start = pending.start;
    let tolerance = 0.5 / geometry.2;
    let reached = match pending.target {
        Target::Size((width, height)) => {
            !maximized
                && !fullscreen
                && (width - geometry.0).abs() <= tolerance
                && (height - geometry.1).abs() <= tolerance
        }
        Target::Maximized(value) => maximized == value && !fullscreen,
        Target::Fullscreen(value) => fullscreen == value,
    };
    if reached {
        *request = None;
    }
    start
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::origin::{Origin, Source};
    use std::time::Instant;

    #[test]
    fn all_command_targets_preserve_replace_complete_and_expire() {
        let at = Instant::now();
        let first = ActionStart::at(at, Origin::Dispatch(at));
        let second = ActionStart::at(
            at + Duration::from_millis(10),
            Origin::Dispatch(at + Duration::from_millis(10)),
        );
        let observed = ActionStart::at(
            at + Duration::from_millis(20),
            Origin::Autonomous(Source::WindowGeometry),
        );
        let targets = [
            (Target::Size((800., 700.)), (800., false, false)),
            (Target::Maximized(true), (1920., true, false)),
            (Target::Maximized(false), (1000., false, false)),
            (Target::Fullscreen(true), (1920., false, true)),
            (Target::Fullscreen(false), (1000., false, false)),
        ];
        for (old, _) in targets {
            for (target, (width, max, full)) in targets {
                for intermediate in 0..=2 {
                    let mut request = None;
                    replace(&mut request, old, first);
                    replace(&mut request, target, second);
                    for i in 0..intermediate {
                        // A foreign notification also belongs to the current request until completion.
                        assert_eq!(
                            observe_state(
                                &mut request,
                                (1700. - i as f32, 700., 1.),
                                !max,
                                !full,
                                observed
                            )
                            .at,
                            second.at
                        );
                        assert!(request.is_some());
                    }
                    assert_eq!(
                        observe_state(&mut request, (width, 700., 1.), max, full, observed).at,
                        second.at
                    );
                    assert!(request.is_none());
                    assert_eq!(
                        observe_state(&mut request, (width, 700., 1.), max, full, observed).at,
                        observed.at
                    );
                    replace(&mut request, target, second);
                    let expired = ActionStart::at(at + Duration::from_secs(3), observed.origin);
                    assert_eq!(
                        observe_state(&mut request, (1700., 700., 1.), !max, !full, expired).at,
                        expired.at
                    );
                    assert!(request.is_none());
                }
            }
        }
    }

    #[test]
    fn notifications_keep_the_owner_until_target_cancel_replace_or_expiry() {
        let at = Instant::now();
        let owner = ActionStart::at(at, Origin::Dispatch(at));
        let observed = ActionStart::at(
            at + Duration::from_millis(20),
            Origin::Autonomous(Source::WindowGeometry),
        );
        for widths in [
            vec![800.],
            vec![1800., 800.],
            vec![1800., 1700., 800.],
            vec![1800.],
            vec![801., 1600., 800.],
        ] {
            let mut request = Some(ResizeRequest::new((800., 700.), owner));
            for width in widths {
                assert_eq!(
                    observe(&mut request, (width, 700., 1.), observed).at,
                    owner.at
                );
                assert_eq!(request.is_none(), width == 800.);
            }
        }
        let mut request = Some(ResizeRequest::new((800., 700.), owner));
        let expired = ActionStart::at(at + Duration::from_secs(3), observed.origin);
        assert_eq!(
            observe(&mut request, (800., 700., 1.), expired).at,
            expired.at
        );
        assert!(request.is_none());
        // A new explicit request replaces the previous cause; cancellation clears it.
        request = Some(ResizeRequest::new((900., 700.), observed));
        let later = ActionStart::at(at + Duration::from_millis(40), observed.origin);
        assert_eq!(
            observe(&mut request, (800., 700., 1.), later).at,
            observed.at
        );
        assert!(request.is_some());
        assert_eq!(
            observe(&mut request, (900., 700., 1.), later).at,
            observed.at
        );
        assert!(request.is_none());
        request = None;
        assert_eq!(
            observe(&mut request, (800., 700., 1.), observed).at,
            observed.at
        );
    }
}
