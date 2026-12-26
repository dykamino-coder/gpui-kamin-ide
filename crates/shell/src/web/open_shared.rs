//! Открытие общих текстур Chromium в нашем устройстве D3D11.
//!
//! CEF отдаёт кадр номером общего буфера. Открыть его нужно в ТОМ ЖЕ
//! устройстве, которым рисуется интерфейс, иначе текстуру не показать.

use super::gpu_texture::GpuTexture;
use std::sync::atomic::Ordering;

/// Открыть текстуру буфера. БЕЗ КЭША по номеру — намеренно: номер хэндла ОС
/// переиспользует для НОВОЙ текстуры после закрытия старой, и кэш отдавал
/// мёртвую текстуру с застывшим кадром — на скролле контент «отскакивал на
/// пару кадров назад» (стенд `check_web_scroll`: 2000 → 1818; чем больше был
/// кэш, тем чаще). Открытие через ядро стоит микросекунды — это дешевле
/// одного неверного кадра.
pub(crate) fn open_by_handle(device: isize, handle: isize) -> Result<GpuTexture, Refusal> {
    let raw = open_shared(device as *mut _, handle)?;
    unsafe { GpuTexture::from_owned(raw) }.ok_or(Refusal::Device)
}

/// Why a frame did not open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Refusal {
    /// The handle is valid (it is opened inside the callback of CEF), but it is
    /// not a texture of our adapter: no later frame of that process opens either.
    Foreign,
    /// Our device cannot open anything now: it is lost or not there yet.
    Device,
}

/// Пожаловаться один раз: в отрисовке нельзя сыпать в лог каждый кадр.
pub(crate) fn warn_once(what: &str) {
    static ONCE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);
    if ONCE.swap(false, Ordering::Relaxed) {
        super::diag_sink::emit_line(format!("[cef] ускоренный путь недоступен: {what}"));
    }
}

/// Открыть общий номер буфера в устройстве gpui и получить свою текстуру.
///
/// `device_raw` — сырой `ID3D11Device` окна; берём его у gpui, чтобы текстура
/// оказалась в ТОМ ЖЕ устройстве, которым рисуется интерфейс.
#[cfg(windows)]
fn open_shared(
    device_raw: *mut std::ffi::c_void,
    handle: isize,
) -> Result<*mut std::ffi::c_void, Refusal> {
    use windows::Win32::Foundation::{E_INVALIDARG, HANDLE};
    use windows::Win32::Graphics::Direct3D11::{ID3D11Device, ID3D11Device1, ID3D11Texture2D};
    use windows::core::Interface;

    if device_raw.is_null() || handle == 0 {
        return Err(Refusal::Device);
    }
    unsafe {
        // Borrowed device: caller держит сильный snapshot до конца open.
        let device = ID3D11Device::from_raw_borrowed(&device_raw).ok_or(Refusal::Device)?;
        let device1: ID3D11Device1 = device.cast().map_err(|_| Refusal::Device)?;
        // CEF 150 отдаёт номер нового образца, но на части драйверов
        // приходит старый — пробуем оба, иначе кадр не показать вовсе.
        let refused = match device1.OpenSharedResource1::<ID3D11Texture2D>(HANDLE(handle as *mut _))
        {
            Ok(texture) => return Ok(texture.into_raw()),
            Err(e) => e,
        };
        let mut legacy: Option<ID3D11Texture2D> = None;
        if device
            .OpenSharedResource(HANDLE(handle as *mut _), &mut legacy)
            .is_ok()
            && let Some(texture) = legacy
        {
            return Ok(texture.into_raw());
        }
        warn_once(&format!("OpenSharedResource1: {refused}"));
        Err(if refused.code() == E_INVALIDARG {
            Refusal::Foreign
        } else {
            Refusal::Device
        })
    }
}

#[cfg(not(windows))]
fn open_shared(
    _device_raw: *mut std::ffi::c_void,
    _handle: isize,
) -> Result<*mut std::ffi::c_void, Refusal> {
    Err(Refusal::Device)
}

/// Кэша больше нет — забывать нечего (см. `open_by_handle`).
pub(crate) fn forget_all() {}
