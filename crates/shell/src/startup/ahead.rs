//! Работа запуска, которой не нужно окно: идёт в своих потоках, пока главный
//! поднимает CEF. Раньше она стояла на главном потоке уже после него.

/// Начать до `web::init`.
pub fn begin() {
    #[cfg(windows)]
    spawn("start-fonts", || {
        if let Err(e) = system_fonts() {
            eprintln!("[boot] список шрифтов соберёт главный поток: {e}");
        }
    });
    spawn("start-icons", crate::icon_raster::prepare);
}

fn spawn(name: &str, work: impl FnOnce() + Send + 'static) {
    // Не завёлся поток — ту же работу сделает главный, когда она понадобится.
    let _ = std::thread::Builder::new().name(name.into()).spawn(work);
}

/// Список шрифтов Windows общий для всех SHARED-фабрик процесса. Собранный
/// здесь, он готов к моменту, когда его спросит текстовая система gpui.
#[cfg(windows)]
fn system_fonts() -> windows::core::Result<()> {
    use windows::Win32::Graphics::DirectWrite::{
        DWRITE_FACTORY_TYPE_SHARED, DWriteCreateFactory, IDWriteFactory,
    };
    let mut fonts = None;
    // SAFETY: фабрика потокобезопасна, `fonts` живёт дольше вызова.
    let factory: IDWriteFactory = unsafe { DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)? };
    unsafe { factory.GetSystemFontCollection(&mut fonts, true)? };
    // Без единого владельца DirectWrite выбросил бы список до прихода gpui.
    std::mem::forget((factory, fonts));
    Ok(())
}
