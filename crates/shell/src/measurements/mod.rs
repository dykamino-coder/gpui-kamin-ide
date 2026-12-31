//! Manual testing on this computer. A UI-thread observer of actions already
//! handled by the shell and frames already submitted to Windows. No polling.

mod series;
mod storage;

pub(crate) use series::{Action, Reading};
use series::{Book, Series};
use std::cell::RefCell;
use std::rc::Rc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

thread_local! {
    static LOCAL: RefCell<Option<Session>> = const { RefCell::new(None) };
}

#[derive(Default)]
struct Session {
    series: Series,
    stamp: Option<u64>,
    other: Book,
    cleared: bool,
    changed: bool,
    covered: bool,
    snapshot: Option<Rc<Report>>,
}

pub(crate) struct Report {
    pub stamp: u64,
    pub software: bool,
    pub covered: bool,
    pub readings: Vec<Reading>,
}

impl Session {
    fn loaded(&mut self, mut archive: storage::Archive, software: bool) {
        self.stamp = Some(archive.stamp);
        if !self.cleared {
            let mut current = std::mem::take(&mut archive.books[usize::from(software)]);
            current.append(std::mem::take(&mut self.series.book));
            self.series.book = current;
            self.other = std::mem::take(&mut archive.books[usize::from(!software)]);
        }
        self.snapshot = None;
    }

    fn begin(&mut self, kind: Action, at: Instant) {
        let day = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
            / 86400;
        self.series.begin(kind, at, day as u32);
    }
}

pub(crate) fn attach(hwnd: isize, cx: &mut gpui::App) {
    #[cfg(windows)]
    if hwnd != 0 {
        LOCAL.replace(Some(Session::default()));
        gpui_windows::observe_presentations(hwnd, submitted);
        let worker = cx.background_executor().spawn(async { storage::load() });
        cx.spawn(async move |_| {
            let archive = worker.await;
            LOCAL.with_borrow_mut(|slot| {
                if let Some(session) = slot {
                    session.loaded(archive, crate::web::software_render());
                }
            });
        })
        .detach();
    }
}

#[cfg(windows)]
fn submitted(status: gpui_windows::Presentation) {
    LOCAL.with_borrow_mut(|slot| {
        if let Some(session) = slot {
            session.covered = status == gpui_windows::Presentation::Occluded;
            if session.covered {
                // Don't charge a later unocclusion to a click or a scroll.
                session.series.finish();
            } else {
                session.changed |= session.series.submitted(Instant::now);
            }
        }
    });
}

pub(crate) fn begin(kind: Action) {
    begin_at(kind, Instant::now());
}

pub(crate) fn begin_at(kind: Action, at: Instant) {
    LOCAL.with_borrow_mut(|slot| {
        if let Some(session) = slot {
            session.begin(kind, at);
        }
    });
}

/// Only the two named strips are measured. Never persist the item key.
pub(crate) fn hover(strip: &str) {
    match strip {
        "chats" => begin(Action::ChatRow),
        "chat-tabs" => begin(Action::ChatTab),
        _ => {}
    }
}

/// Freeze one view of the data until the reader refreshes or reopens it.
pub(crate) fn refresh() {
    LOCAL.with_borrow_mut(|slot| {
        if let Some(s) = slot {
            s.snapshot = None;
        }
    });
}

pub(crate) fn report() -> Option<Rc<Report>> {
    LOCAL.with_borrow_mut(|slot| {
        let s = slot.as_mut()?;
        let stamp = s.stamp?;
        Some(
            s.snapshot
                .get_or_insert_with(|| {
                    s.series.finish();
                    Rc::new(Report {
                        stamp,
                        software: crate::web::software_render(),
                        covered: s.covered,
                        readings: s.series.book.report(),
                    })
                })
                .clone(),
        )
    })
}

pub(crate) fn clear() {
    LOCAL.with_borrow_mut(|slot| {
        if let Some(s) = slot {
            *s = Session {
                stamp: s.stamp,
                covered: s.covered,
                cleared: true,
                ..Session::default()
            };
            storage::clear();
        }
    });
}

/// The application's existing exit flush drains the ordered writer.
pub(crate) fn save() {
    if let Some(mut s) = LOCAL.take()
        && s.changed
        && let Some(stamp) = s.stamp
    {
        s.series.finish();
        let current = s.series.book;
        let books = if crate::web::software_render() {
            [s.other, current]
        } else {
            [current, s.other]
        };
        storage::save(stamp, books);
    }
}

#[cfg(all(windows, test))]
mod tests {
    use super::*;
    use gpui_windows::Presentation::{Occluded, Queued};

    #[test]
    fn an_occluded_frame_cancels_the_pending_action_and_refresh_is_explicit() {
        LOCAL.replace(Some(Session {
            stamp: Some(5),
            ..Session::default()
        }));
        begin(Action::Tools);
        submitted(Occluded);
        let first = report().unwrap();
        assert!(first.covered && first.readings.is_empty());
        submitted(Queued);
        begin(Action::ChatRow);
        submitted(Queued);
        assert!(Rc::ptr_eq(&first, &report().unwrap()));
        refresh();
        let next = report().unwrap();
        assert!(!next.covered);
        assert_eq!(next.readings.len(), 1);
        assert_eq!(next.readings[0].kind, Action::ChatRow);
        LOCAL.take();
    }
}
