//! Работа запуска, которой не нужно окно: идёт в своих потоках, пока главный
//! поднимает CEF. Раньше она стояла на главном потоке уже после него.

pub struct Ahead {
    #[cfg(windows)]
    pub(super) fonts: Option<std::thread::JoinHandle<anyhow::Result<gpui_windows::WindowFonts>>>,
}

/// Начать до web::init. Если поток не запустился, окно сделает работу само.
pub fn begin() -> Ahead {
    #[cfg(windows)]
    let fonts = std::thread::Builder::new()
        .name("start-fonts".into())
        .spawn(gpui_windows::WindowFonts::load)
        .ok();
    let _ = std::thread::Builder::new()
        .name("start-icons".into())
        .spawn(crate::icon_raster::prepare);
    Ahead {
        #[cfg(windows)]
        fonts,
    }
}
