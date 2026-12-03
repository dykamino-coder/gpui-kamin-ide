//! A geometry request owns every notification until its target, cancellation or deadline.

use crate::origin::ActionStart;
use std::time::Duration;

pub struct ResizeRequest {
    target: (f32, f32),
    start: ActionStart,
}

impl ResizeRequest {
    pub fn new(target: (f32, f32), start: ActionStart) -> Self {
        Self { target, start }
    }
}

pub fn observe(
    request: &mut Option<ResizeRequest>,
    geometry: (f32, f32, f32),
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
    if (pending.target.0 - geometry.0).abs() <= tolerance
        && (pending.target.1 - geometry.1).abs() <= tolerance
    {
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
