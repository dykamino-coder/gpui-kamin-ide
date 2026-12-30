//! The picture behind the window: a photo, blurred once and kept.
//!
//! It is seen under the sidebar, in the gaps between the panels and inside
//! popovers. All of them show cuts of one picture, so nothing is blurred while
//! the window paints.

pub(crate) mod drawn;
mod kept;
mod look;
mod paint;
pub(crate) mod photos;
mod prepare;
pub(crate) mod thumbs;
mod tint;

pub(crate) use look::{Kind, Look, MOST_BLUR};
pub(crate) use paint::{layer, moving, paint_cut, panel_ground, panel_wash, set_panels, surface};
pub(crate) use tint::{Hsv, Tint};

use crate::events::StyleEvent;
use crate::host_link::ShellEvent;
use gpui::RenderImage;
use smol::channel::Sender;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// The picture of the window.
#[derive(Clone)]
pub(crate) struct Picture {
    pub(crate) image: Arc<RenderImage>,
    /// It takes the shape of the window: its corners stand in the corners.
    pub(crate) stretched: bool,
}

static SHOWN: Mutex<Option<Picture>> = Mutex::new(None);
/// Number of the last request, and of the last one that was answered: a slower
/// older one must not win.
static ASKED: AtomicU64 = AtomicU64::new(0);
static ANSWERED: AtomicU64 = AtomicU64::new(0);
/// One picture is made at a time; those that wait find out here that they are
/// no longer wanted.
static WORK: Mutex<()> = Mutex::new(());

/// The picture of this frame. `None`: the person chose none, or it is not
/// ready yet.
pub(crate) fn shown() -> Option<Picture> {
    SHOWN.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Puts the picture in place and gives back the one before it: its owner takes
/// it out of the atlas.
pub(crate) fn show(picture: Option<Picture>) -> Option<Picture> {
    std::mem::replace(
        &mut *SHOWN.lock().unwrap_or_else(|e| e.into_inner()),
        picture,
    )
}

/// What the last run left behind its window, in BGRA, and how much its panels
/// hide of it, from 0 to 1.
pub(crate) fn kept_pixels(
    layout: &serde_json::Value,
    dark: bool,
) -> Option<(image::RgbaImage, f32)> {
    let look = Look::on_disk(layout);
    let pixels = kept::pixels(&look, dark)?;
    Some((pixels, look.panels / 100.0))
}

/// Only boot may need a cached picture synchronously for the first frame.
/// A preview during a drag never touches the disk cache.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Request {
    Startup,
    Change,
    Preview,
}

pub(crate) fn ask(look: Look, dark: bool, request: Request, tx: &Sender<ShellEvent>) {
    let keep = request != Request::Preview;
    let number = ASKED.fetch_add(1, Ordering::AcqRel) + 1;
    let stretched = look.kind != Kind::Photo;
    let send = move |tx: &Sender<ShellEvent>, image: Option<Arc<RenderImage>>| {
        let picture = image.map(|image| Picture { image, stretched });
        if ASKED.load(Ordering::Acquire) == number
            && ANSWERED.fetch_max(number, Ordering::AcqRel) < number
        {
            let _ = tx.try_send(ShellEvent::Style(StyleEvent::PictureReady(picture)));
        }
    };
    if look.photo.is_empty() && !stretched {
        return send(tx, None);
    }
    if request == Request::Startup
        && let Some(picture) = kept::read(&look, dark)
    {
        return send(tx, Some(picture));
    }
    let tx = tx.clone();
    std::thread::spawn(move || {
        let _one = WORK.lock().unwrap_or_else(|e| e.into_inner());
        if ASKED.load(Ordering::Acquire) != number {
            return;
        }
        if request == Request::Change {
            let cached = kept::read(&look, dark);
            // A newer choice may have arrived while a slow disk was busy.
            if ASKED.load(Ordering::Acquire) != number {
                return;
            }
            if let Some(image) = cached {
                return send(&tx, Some(image));
            }
        }
        let recipe = look.recipe(dark);
        if stretched {
            let size = (recipe.longest, recipe.longest * 5 / 8);
            let pixels = prepare::toned(&drawn::pixels(&look, dark, size), size, recipe);
            if keep {
                kept::write(&look, dark, &pixels);
            }
            return send(&tx, Some(kept::picture(pixels)));
        }
        let Some(photo) = photos::small(&look.photo, recipe.longest, !keep) else {
            eprintln!("[backdrop] {} cannot be read", look.photo);
            return send(&tx, None);
        };
        let pixels = prepare::prepare(&photo, recipe);
        if keep {
            kept::write(&look, dark, &pixels);
        }
        send(&tx, Some(kept::picture(pixels)));
    });
}
