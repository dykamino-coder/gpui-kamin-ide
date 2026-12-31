//! Manual testing on this computer. A UI-thread observer of actions already
//! handled by the shell and frames already submitted to Windows. No polling.

pub(crate) mod chat;
mod opening;
mod series;
mod storage;

pub(crate) use opening::{Start, retain};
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
    interval: u64,
    chat: Option<chat::Choice>,
    chat_visible: bool,
    stamp: Option<u64>,
    other: Book,
    cleared: bool,
    changed: bool,
    pause: Pause,
    opening: Option<crate::ui::motion::bloom::Observation>,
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
        self.series.begin(kind, at, today());
    }
}

fn today() -> u32 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    (now.as_secs() / 86400) as u32
}

pub(crate) fn attach<V: 'static>(
    hwnd: isize,
    window: &mut gpui::Window,
    cx: &mut gpui::Context<V>,
) {
    #[cfg(windows)]
    if hwnd != 0 {
        let pause = Pause {
            hidden: !window.is_visible(),
            inactive: !window.is_window_active(),
            ..Pause::default()
        };
        LOCAL.replace(Some(Session {
            pause,
            chat_visible: crate::web::is_visible(crate::host::webview_documents::CHAT_VIEW_ID),
            ..Session::default()
        }));
        gpui_windows::observe_presentations(hwnd, submitted);
        window
            .observe_window_visibility(|shown, _, _| visibility(|p| p.hidden = !shown.is_visible()))
            .detach();
        cx.observe_window_activation(window, |_, window, _| {
            visibility(|p| p.inactive = !window.is_window_active())
        })
        .detach();
        let cx: &mut gpui::App = cx;
        cx.on_system_sleep(|_| visibility(|p| p.asleep = true))
            .detach();
        cx.on_system_wake(|_| visibility(|p| p.asleep = false))
            .detach();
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

/// Stop measuring immediately, even when hiding the window stops Present itself.
#[derive(Default, Clone, Copy)]
struct Pause {
    occluded: bool,
    hidden: bool,
    inactive: bool,
    asleep: bool,
}

impl Pause {
    fn blocked(self) -> bool {
        self.hidden || self.occluded || self.inactive || self.asleep
    }
}

fn visibility(set: impl FnOnce(&mut Pause)) {
    LOCAL.with_borrow_mut(|slot| {
        if let Some(s) = slot {
            set(&mut s.pause);
            if s.pause.blocked() {
                s.chat = None;
                s.cancel();
            }
        }
    });
}

#[cfg(windows)]
fn submitted(status: gpui_windows::Presentation) {
    use gpui_windows::Presentation;
    LOCAL.with_borrow_mut(|slot| {
        let Some(s) = slot else {
            return;
        };
        match status {
            Presentation::Occluded => {
                s.pause.occluded = true;
                s.chat = None;
                s.cancel();
            }
            Presentation::Queued(marker) => {
                s.pause.occluded = false;
                if marker != 0 && gpui_windows::presentation_interval() != Some(s.interval) {
                    s.cancel();
                } else if marker != 0 {
                    s.changed |=
                        s.series
                            .submitted(marker, || s.opening.as_ref()?.position(), Instant::now);
                }
            }
        }
    });
}

/// Called after the actual sheet has painted. A later full scene starts
/// unmarked. A live step of this same scene keeps the marker.
pub(crate) fn painted(
    id: &str,
    bloom: &crate::ui::motion::bloom::Bloom,
    at: gpui::Bounds<gpui::Pixels>,
    window: &mut gpui::Window,
) {
    if at.is_empty()
        || !at.intersects(&gpui::Bounds::new(
            gpui::Point::default(),
            window.viewport_size(),
        ))
    {
        return;
    }
    LOCAL.with_borrow_mut(|slot| {
        if let Some(s) = slot
            && let Some(marker) = s.series.marker(id)
        {
            s.opening = Some(bloom.observation());
            window.mark_presentation(marker);
        }
    });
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
                    Rc::new(Report {
                        stamp,
                        software: crate::web::software_render(),
                        covered: s.pause.blocked(),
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
            s.cancel();
            s.series.book = Book::default();
            s.other = Book::default();
            s.snapshot = None;
            s.changed = false;
            s.cleared = true;
            s.chat = None;
            storage::clear();
        }
    });
}

/// The application's existing exit flush drains the ordered writer.
pub(crate) fn save() {
    if let Some(s) = LOCAL.take()
        && s.changed
        && let Some(stamp) = s.stamp
    {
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
mod tests;
