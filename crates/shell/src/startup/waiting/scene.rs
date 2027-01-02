//! The ring in the window of the wait, on a graphics device made of software:
//! that one is there at once and wakes no driver.

use super::kept::{self, Kept};
use super::ring::{
    art::{Stand, State},
    layer::Layer,
    tree::Tree,
    words::{Said, Writer},
};
use super::stand;
use std::sync::mpsc::{Sender, channel};
use std::time::Instant;
use windows::Win32::Foundation::{HMODULE, HWND};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_WARP;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::Win32::Graphics::Dxgi::IDXGIDevice;
use windows::core::{Interface as _, Result};

/// The ring in this window.
pub(super) struct Scene {
    d3d: ID3D11Device,
    device: IDCompositionDevice,
    target: IDCompositionTarget,
    writer: Writer,
    /// Where the green layers are waited for.
    green: Option<Sender<State>>,
    dark: bool,
    /// When it came up.
    pub(super) began: Option<Instant>,
    drawn: Option<(Stand, Tree)>,
    /// The start takes long.
    pub(super) long: bool,
}

impl Scene {
    pub(super) fn new(hwnd: HWND, dark: bool) -> Result<Self> {
        let d3d = software()?;
        // SAFETY: plain calls; the thread that owns the window makes them.
        unsafe {
            let device: IDCompositionDevice =
                DCompositionCreateDevice2(&d3d.cast::<IDXGIDevice>()?)?;
            let target = device.CreateTargetForHwnd(hwnd, true)?;
            Ok(Self {
                d3d,
                device,
                target,
                writer: Writer::new(crate::startup::GEIST)?,
                green: None,
                dark,
                began: None,
                drawn: None,
                long: false,
            })
        }
    }

    fn said(&self) -> Said {
        let stage = *super::STAGE.lock().unwrap_or_else(|e| e.into_inner());
        stage.words(self.long)
    }

    /// The whole picture for the size the window has now.
    pub(super) fn draw(&mut self, hwnd: HWND) -> Result<()> {
        let Some(stand) = stand::of(hwnd, self.dark) else {
            return Ok(());
        };
        if self.drawn.as_ref().is_some_and(|(at, _)| *at == stand) {
            return Ok(());
        }
        let behind = [stand.ground(), stand.cross()];
        let loads = stand.state(false);
        let since = self.began.map_or(0.0, |at| at.elapsed().as_secs_f64());
        let moves = super::moves();
        let mut tree = Tree::new(
            &self.device,
            &self.d3d,
            stand.window,
            &behind,
            &loads,
            since,
            moves,
        )?;
        let (words, sign) = self.write(stand)?;
        tree.say(&words, sign.as_ref())?;
        // SAFETY: both belong to this device.
        unsafe { self.target.SetRoot(&tree.root)? };
        let (green, ready) = channel();
        self.green = Some(green);
        kept::keep(Kept {
            began: self.began,
            d3d: self.d3d.clone(),
            stand,
            behind,
            loads,
            ready,
            words,
            sign,
        });
        self.drawn = Some((stand, tree));
        if self.began.is_some() {
            self.answer();
        }
        Ok(())
    }

    /// What the window of the program needs for its answer.
    pub(super) fn answer(&mut self) {
        if let (Some((stand, _)), Some(green)) = (&self.drawn, self.green.take()) {
            // Nobody may be waiting any more.
            let _ = green.send(stand.state(true));
        }
    }

    fn write(&self, stand: Stand) -> Result<(Layer, Option<Layer>)> {
        let (words, sign) = self.writer.picture(stand, self.said())?;
        Ok((words, stand.sign(sign)))
    }

    /// The reason of the wait has changed.
    pub(super) fn say(&mut self) -> Result<()> {
        let Some((stand, _)) = self.drawn else {
            return Ok(());
        };
        let (words, sign) = self.write(stand)?;
        if let Some((_, tree)) = &mut self.drawn {
            tree.say(&words, sign.as_ref())?;
            tree.commit()?;
        }
        kept::add(|kept| (kept.words, kept.sign) = (words, sign));
        Ok(())
    }

    pub(super) fn is_drawn(&self) -> bool {
        self.drawn.is_some()
    }

    pub(super) fn commit(&self) -> Result<()> {
        (self.drawn.as_ref()).map_or(Ok(()), |(_, tree)| tree.commit())
    }
}

impl Drop for Scene {
    /// The compositor lets go of the pictures, and with them of the software
    /// that made them, only at the commit after the one that took them away.
    fn drop(&mut self) {
        // SAFETY: plain calls on live objects, on the thread of the window.
        unsafe {
            let _ = self.target.SetRoot(None);
            let _ = self.device.Commit();
            self.drawn = None;
            let _ = self.device.WaitForCommitCompletion();
            let _ = self.device.Commit();
        }
    }
}

/// The thread of the program goes on with it.
pub(super) fn software() -> Result<ID3D11Device> {
    let mut d3d = None;
    // SAFETY: plain calls.
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_WARP,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut d3d),
            None,
            None,
        )?;
        let d3d: ID3D11Device = d3d.ok_or_else(windows::core::Error::from_thread)?;
        let both: ID3D11Multithread = d3d.GetImmediateContext()?.cast()?;
        let _ = both.SetMultithreadProtected(true);
        Ok(d3d)
    }
}
