//! Копия кадра CEF в НАШУ текстуру — под захватом keyed mutex.
//!
//! Так делает эталонный `cef-mixer`, и это единственный правильный способ:
//! общая текстура Chromium защищена `IDXGIKeyedMutex`, и читать её напрямую из
//! своей отрисовки нельзя. Без захвата драйвер тормозит и подвисает — то самое
//! «залипло при быстром ресайзе».
//!
//! Копия делается на ГПУ (`CopyResource`) и на потоке отрисовки: контекст D3D11
//! не потокобезопасен, а на этом потоке им и так пользуется gpui.

use super::gpu_texture::GpuTexture;
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// Наши приватные текстуры по вью: НЕСКОЛЬКО последних размеров, а не одна.
///
/// При ресайзе кадры идут вперемешку — старый размер (перевёрстка ещё не
/// доехала) и новый; с одной текстурой каждый такой перескок = `CreateTexture2D`
/// заново, а это десятки мс на RDP и ровно тот случай, когда панель «залипает».
/// Держим до `OWN_KEEP` штук и выбираем подходящую по описанию.
static OWN: LazyLock<Mutex<HashMap<String, Vec<GpuTexture>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Сколько размеров помнить на вью. Двух хватает на «туда-обратно» при драге,
/// третий — запас на промежуточный размер; больше держать незачем: каждая
/// текстура это w×h×4 байт видеопамяти.
const OWN_KEEP: usize = 3;
static RETRIES: LazyLock<Mutex<HashMap<String, super::keyed_access::RetryBudget>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static RECOVERY: LazyLock<Mutex<HashMap<String, super::keyed_access::RetryBudget>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Views whose last `copy_into_own` copied the producer's texture; a retried
/// copy returns the previous texture and must not consume the frame's damage.
static COPIED: LazyLock<Mutex<std::collections::HashSet<String>>> = LazyLock::new(Default::default);

/// Whether the last `copy_into_own` of view `id` copied a frame (read once).
pub(crate) fn take_copied(id: &str) -> bool {
    COPIED.lock().is_ok_and(|mut copied| copied.remove(id))
}

pub(crate) fn frame_arrived(id: &str) {
    if let Ok(mut retries) = RETRIES.lock() {
        retries.remove(id);
    }
}

/// Drop renderer resources while retaining the view's producer recovery budget.
/// Restarting the producer must not grant another unbounded set of retries.
pub(crate) fn forget_renderer(id: &str) {
    frame_arrived(id);
    if let Ok(mut copied) = COPIED.lock() {
        copied.remove(id);
    }
    if let Ok(mut map) = OWN.lock() {
        map.remove(id);
    }
}

/// Forget the view itself, including its lifetime recovery budget.
pub(crate) fn forget_view(id: &str) {
    forget_renderer(id);
    if let Ok(mut recovery) = RECOVERY.lock() {
        recovery.remove(id);
    }
}

/// Забыть свои текстуры: после пересоздания устройства D3D11 они мертвы.
pub(crate) fn forget_all() {
    if let Ok(mut recovery) = RECOVERY.lock() {
        recovery.clear();
    }
    if let Ok(mut retries) = RETRIES.lock() {
        retries.clear();
    }
    if let Ok(mut map) = OWN.lock() {
        map.clear();
    }
}

/// Скопировать кадр CEF в свою текстуру и вернуть её.
///
/// `shared` — открытая текстура Chromium, `device`/`context` — наши.
#[cfg(windows)]
pub(crate) fn copy_into_own(
    id: &str,
    device_raw: *mut std::ffi::c_void,
    context_raw: *mut std::ffi::c_void,
    shared: &GpuTexture,
) -> Option<GpuTexture> {
    copy_damage_into_own(id, device_raw, context_raw, shared, None)
}

/// A rectangle of the producer's buffer: x, y, w, h.
pub(crate) type Rect = (i32, i32, i32, i32);

/// Like [`copy_into_own`], but with `damage = Some((shown, rect))` only
/// `rect` is copied when the own texture picked is `shown`, the texture that
/// holds the view's previous frame.
///
/// The own texture then changes only where the producer reported a repaint.
/// CEF's frames also change texels it does not report: the translucent
/// antialiased texels of a page's rounded corners drift by a level or two
/// from frame to frame (measured live on the Bridge Console, INC-2026-0064).
/// A whole copy carried that drift into the texture outside the reported
/// damage, so a later whole redraw of the window differed from the frames
/// presented by damage. Chromium's own compositor shows an embedded surface
/// the same way: outside the surface damage the previous output stays.
#[cfg(windows)]
pub(crate) fn copy_damage_into_own(
    id: &str,
    device_raw: *mut std::ffi::c_void,
    context_raw: *mut std::ffi::c_void,
    shared: &GpuTexture,
    damage: Option<(&GpuTexture, Rect)>,
) -> Option<GpuTexture> {
    use windows::Win32::Graphics::Direct3D11::{
        D3D11_BIND_SHADER_RESOURCE, D3D11_BOX, D3D11_USAGE_DEFAULT, ID3D11Device,
        ID3D11DeviceContext, ID3D11Texture2D,
    };
    use windows::Win32::Graphics::Dxgi::IDXGIKeyedMutex;
    use windows::core::Interface;

    if device_raw.is_null() || context_raw.is_null() {
        return None;
    }
    // Описание источника: копирование требует полного совпадения размера,
    // формата и числа уровней, поэтому свою текстуру строим по нему.
    let src_desc = shared.desc();

    unsafe {
        // Borrowed pointers: owning snapshots живут у caller до конца копии.
        let device = ID3D11Device::from_raw_borrowed(&device_raw)?;
        let context = ID3D11DeviceContext::from_raw_borrowed(&context_raw)?;

        let owner = context.GetDevice().ok()?;
        if owner.as_raw() != device_raw || !shared.belongs_to(device_raw) {
            return None;
        }
        (|| {
            // Прежняя своя текстура годится, только если описание сходится.
            // Ищем среди запомненных размеров — при осцилляции ресайза нужный
            // почти всегда уже создан.
            let fitting = OWN.lock().ok().and_then(|m| {
                m.get(id).and_then(|pool| {
                    pool.iter()
                        .find(|texture| {
                            let desc = texture.desc();
                            texture.belongs_to(device_raw)
                                && desc.Width == src_desc.Width
                                && desc.Height == src_desc.Height
                                && desc.Format == src_desc.Format
                        })
                        .cloned()
                })
            });
            let fresh = fitting.is_none();
            // Only the reported rectangle, when the own texture holds the
            // previous frame of this view; otherwise the whole buffer.
            let region = damage
                .filter(|(shown, _)| fitting.as_ref().is_some_and(|own| own.same_as(shown)))
                .and_then(|(_, rect)| damage_box(rect, src_desc.Width, src_desc.Height))
                .map(|(left, top, right, bottom)| D3D11_BOX {
                    left,
                    top,
                    front: 0,
                    right,
                    bottom,
                    back: 1,
                });
            let own = match fitting.clone() {
                Some(texture) => texture,
                None => {
                    let mut desc = src_desc;
                    // Своя текстура обычная: не общая, только для чтения шейдером.
                    desc.Usage = D3D11_USAGE_DEFAULT;
                    desc.BindFlags = D3D11_BIND_SHADER_RESOURCE.0 as u32;
                    desc.CPUAccessFlags = 0;
                    desc.MiscFlags = 0;
                    let mut created: Option<ID3D11Texture2D> = None;
                    device
                        .CreateTexture2D(&desc, None, Some(&mut created))
                        .ok()?;
                    GpuTexture::from_owned(created?.into_raw())?
                }
            };

            // Raw HRESULT: WAIT_TIMEOUT и WAIT_ABANDONED положительны, но
            // не дают права читать поверхность или вызывать ReleaseSync.
            let mutex: Option<IDXGIKeyedMutex> = shared.raw().cast().ok();
            // Debug acceptance: an armed wait fault replaces the raw status
            // before any AcquireSync (also without a keyed mutex) and enters
            // the same exact-status branch below.
            #[cfg(debug_assertions)]
            let injected = super::acceptance::injected_wait(id, mutex.is_some());
            #[cfg(not(debug_assertions))]
            let injected: Option<i32> = None;
            // CEF 154 shares OnAcceleratedPaint textures without a keyed
            // mutex (observed live): such a texture has no wait to fail and is
            // copied unsynchronized as before (`Some(0)`, no ReleaseSync).
            // Treating it as abandoned dropped every accelerated frame.
            let status = injected
                .or_else(|| Some(mutex.as_ref().map_or(0, |m| super::keyed_mutex::acquire(m))));
            #[cfg(debug_assertions)]
            let (copied, released) = (std::cell::Cell::new(false), std::cell::Cell::new(false));
            let access = super::keyed_access::with_access(
                status,
                || {
                    #[cfg(debug_assertions)]
                    copied.set(true);
                    match &region {
                        Some(region) => context.CopySubresourceRegion(
                            own.raw(),
                            0,
                            region.left,
                            region.top,
                            0,
                            shared.raw(),
                            0,
                            Some(region as *const _),
                        ),
                        None => context.CopyResource(own.raw(), shared.raw()),
                    }
                },
                || {
                    if let Some(m) = &mutex {
                        #[cfg(debug_assertions)]
                        released.set(true);
                        let _ = m.ReleaseSync(0);
                    }
                },
            );
            #[cfg(debug_assertions)]
            if let Some(status) = injected {
                super::acceptance::acceptance_log(format!(
                    "[acceptance] mutex_result view={id} status={status} copied={} released={} access={access:?}",
                    copied.get(),
                    released.get()
                ));
            }
            match access {
                super::keyed_access::Access::Retry => {
                    super::diag::busy();
                    if RETRIES
                        .lock()
                        .is_ok_and(|mut retries| retries.entry(id.to_string()).or_default().take())
                    {
                        super::repaint_requested();
                    }
                    // Только успешно скопированный прежний кадр. Новая own
                    // текстура до CopyResource не содержит валидных пикселей.
                    return fitting;
                }
                super::keyed_access::Access::Recreate => {
                    let view = id.strip_suffix("::popup").unwrap_or(id);
                    let mut budget = RECOVERY.lock().ok()?.get(view).cloned().unwrap_or_default();
                    let retry = budget.take();
                    forget_renderer(view);
                    super::shared_texture::forget_view(view);
                    super::popup::forget_view(view);
                    RECOVERY.lock().ok()?.insert(view.to_string(), budget);
                    // Поверхность принадлежит producer: простое повторное
                    // открытие abandoned handle её не восстанавливает.
                    if retry {
                        super::browsers::close(view);
                        super::repaint_requested();
                    }
                    return None;
                }
                super::keyed_access::Access::Copied => {
                    if let Ok(mut recovery) = RECOVERY.lock() {
                        recovery.remove(id.strip_suffix("::popup").unwrap_or(id));
                    }
                    frame_arrived(id);
                    if let Ok(mut copied) = COPIED.lock() {
                        copied.insert(id.to_string());
                    }
                }
            }
            if fresh && let Ok(mut map) = OWN.lock() {
                let pool = map.entry(id.to_string()).or_default();
                pool.insert(0, own.clone());
                pool.truncate(OWN_KEEP);
            }
            Some(own)
        })()
    }
}

#[cfg(not(windows))]
pub(crate) fn copy_damage_into_own(
    _id: &str,
    _device_raw: *mut std::ffi::c_void,
    _context_raw: *mut std::ffi::c_void,
    _shared: &GpuTexture,
    _damage: Option<(&GpuTexture, Rect)>,
) -> Option<GpuTexture> {
    None
}

/// The texel box of damage `rect` inside a `w` x `h` buffer: left, top,
/// right, bottom; `None` when nothing of it is inside.
#[cfg(any(windows, test))]
fn damage_box((x, y, dw, dh): Rect, w: u32, h: u32) -> Option<(u32, u32, u32, u32)> {
    let left = x.max(0) as i64;
    let top = y.max(0) as i64;
    let right = (x as i64 + dw as i64).min(w as i64);
    let bottom = (y as i64 + dh as i64).min(h as i64);
    (right > left && bottom > top).then_some((left as u32, top as u32, right as u32, bottom as u32))
}

#[cfg(not(windows))]
pub(crate) fn copy_into_own(
    _id: &str,
    _device_raw: *mut std::ffi::c_void,
    _context_raw: *mut std::ffi::c_void,
    _shared: &GpuTexture,
) -> Option<GpuTexture> {
    None
}

#[cfg(all(test, windows))]
#[path = "device_copy_tests.rs"]
mod device_tests;

#[cfg(all(test, windows))]
#[path = "copy_frame_tests.rs"]
mod tests;
