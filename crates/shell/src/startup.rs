//! Настройка приложения шелла: instrumentation, шрифты, клавиши и начальная тема.

use crate::{actions, assets, theme_sync};

mod ahead;
mod events;
mod gpu;
pub(crate) mod waiting;
pub use ahead::begin as begin_ahead;
pub use events::{before_the_first_frame, before_the_window, take};
pub use gpu::run;
#[cfg(windows)]
pub use gpu::window_adapter_luid;

/// The font of the interface.
static GEIST: &[u8] = include_bytes!("../assets/fonts/Geist-Variable.ttf");

// Шелл не зависит от HTML-движка: окружение читает собственный host запуска.
#[allow(
    clippy::disallowed_methods,
    reason = "shell launch reads process configuration"
)]
fn instrumentation() -> gpui::InstrumentationConfig {
    let debug_device = gpui::DebugDevice::Default;
    #[cfg(debug_assertions)]
    let debug_device = match std::env::var("KAMIN_DEBUG_D3D_DEVICE").as_deref() {
        Ok("warp") => gpui::DebugDevice::Warp,
        Ok("d3d11on12") => gpui::DebugDevice::D3D11On12,
        _ => debug_device,
    };
    gpui::InstrumentationConfig {
        prepaint: std::env::var("KAMIN_PREPAINT_PROF").as_deref() == Ok("1"),
        request_layout: false,
        gpu_timing: std::env::var("KAMIN_DIAG_GPU_TIMING").as_deref() == Ok("1"),
        scale_factor: std::env::var("KAMIN_FORCE_SCALE")
            .ok()
            .and_then(|v| v.parse().ok()),
        debug_device,
    }
}

#[allow(clippy::print_stdout, reason = "startup reports loaded icon fonts")]
pub fn configure(cx: &mut gpui::App) {
    crate::interface_size::start();
    crate::ui::icon::prepare_mark(cx);
    crate::shutdown::tell_what_was_not_saved();
    // Prefer ClearType. GPUI checks whether each target can blend LCD coverage.
    cx.set_text_rendering_mode(gpui::TextRenderingMode::Subpixel);
    // Шрифты вложены в бинарь.
    // Сабсеты ТЕ ЖЕ, что шипит kamin-ide; name-таблица починена
    // (апстрим: family «96pt ExtraBold», STAT-синтез — см. память).
    cx.text_system()
        .add_fonts(vec![
            std::borrow::Cow::Borrowed(GEIST),
            std::borrow::Cow::Borrowed(
                include_bytes!("../assets/fonts/JetBrainsMono-Variable.ttf").as_slice(),
            ),
            std::borrow::Cow::Borrowed(
                include_bytes!("../assets/fonts/JetBrainsMono-Italic-Variable.ttf").as_slice(),
            ),
            std::borrow::Cow::Borrowed(include_bytes!("../assets/fonts/codicon.ttf").as_slice()),
        ])
        .expect("embed fonts");
    for name in cx.text_system().all_font_names() {
        let l = name.to_lowercase();
        if l.contains("codicon") {
            println!("font family loaded: {name}");
        }
    }

    gpui_component::init(cx);
    // Клавиши шелла (роутятся через key_context "Root").
    // «!webview»: при фокусе В СТРАНИЦЕ (CEF) биндинг молчит, и клавиша
    // уходит листенеру обёртки → в Chromium. gpui матчит биндинги РАНЬШЕ
    // key-листенеров, поэтому Enter/Escape/Ctrl+S иначе срабатывали как
    // действия шелла и до чата не доходили. `Not` в предикате проверяет
    // ВЕСЬ стек контекстов (`keymap/context.rs:284`) — глубина работает.
    // Палитра — глобальная, работает и из страницы.
    // В терминале Enter, Tab, Escape, F2 и сочетания readline/vim — его
    // программе (`state/term_input.rs`); приложению, как в VS Code, остаются
    // палитра и поиски.
    let shell_keys = Some("Root && !webview && !Terminal");
    cx.bind_keys([
        gpui::KeyBinding::new("ctrl-shift-p", actions::TogglePalette, Some("Root")),
        gpui::KeyBinding::new("ctrl-p", actions::ToggleQuickOpen, Some("Root && !webview")),
        gpui::KeyBinding::new(
            "ctrl-shift-f",
            actions::ToggleFindInFiles,
            Some("Root && !webview"),
        ),
        gpui::KeyBinding::new("ctrl-t", actions::ToggleWorkspaceSymbols, shell_keys),
        gpui::KeyBinding::new("escape", actions::CloseOverlay, shell_keys),
        gpui::KeyBinding::new("escape", actions::CloseOverlay, Some("Overlay")),
        // Enter обрабатывается ЗДЕСЬ, в главном окне: обработчики
        // оверлеев висят на элементах overlay-слоя и не получают
        // клавиатуру — фокус инпута живёт в main.
        gpui::KeyBinding::new("enter", actions::PressEnter, shell_keys),
        gpui::KeyBinding::new("tab", actions::FocusNext, shell_keys),
        gpui::KeyBinding::new("shift-tab", actions::FocusPrevious, shell_keys),
        gpui::KeyBinding::new("ctrl-s", actions::SaveFile, shell_keys),
        gpui::KeyBinding::new(
            "ctrl-w",
            actions::CloseEditorFile,
            Some("Root && !Overlay && !webview && !Terminal"),
        ),
        gpui::KeyBinding::new("ctrl-b", actions::ToggleSidebarAction, shell_keys),
        gpui::KeyBinding::new("ctrl-z", actions::UndoFileOp, shell_keys),
        gpui::KeyBinding::new("f2", actions::RenameActiveSession, shell_keys),
        gpui::KeyBinding::new("f2", actions::RenameActiveSession, Some("Zen > webview")),
        // A chosen chat has the keyboard at once; its tab is renamed as before.
        gpui::KeyBinding::new("f2", actions::RenameActiveSession, Some("Chat")),
    ]);
    // Тема gpui-component: полный сет + оверрайды палитры KaminIDE
    // (общая точка с Appearance-переключателем — theme_sync).
    // Сначала КЭШ contributed-темы (мгновенно, до загрузки расширения-
    // поставщика — бут раньше шёл на дефолтной теме до прихода реестра);
    // без кэша — builtin по персисту themeChoice.
    if !theme_sync::apply_kept(cx) {
        let choice = crate::layout_store::load_raw_key("themeChoice")
            .and_then(|v| v.as_str().map(str::to_string));
        let kind = if choice.as_deref() == Some("light") {
            kamin_theme::ThemeKind::Light
        } else {
            kamin_theme::ThemeKind::Dark
        };
        theme_sync::apply(kind, cx);
    }
}

/// Only the application owns the listener. Closing a test window must not
/// retire the listener for other windows in the same process.
pub fn on_exit(cx: &mut gpui::App) {
    // Закрытие главного окна закрывает и тосты: иначе цикл gpui ждал их.
    cx.on_window_closed(|cx, _| {
        if !cx
            .windows()
            .iter()
            .any(|w| w.downcast::<gpui_component::Root>().is_some())
        {
            crate::shutdown::closing();
        }
        crate::toast::close_all_if_alone(cx);
    })
    .detach();
    // После выхода задачи ещё крутятся, пока платформа ждёт окна: тост,
    // пришедший в это время, держал бы процесс.
    cx.on_app_quit(|_| {
        crate::shutdown::closing();
        crate::toast::stop_for_quit();
        std::future::ready(())
    })
    .detach();
}

/// Передать запуск существующему окну либо подготовить новое.
pub fn forward_launch() -> bool {
    // Single-instance: живой инстанс (probe-порт отвечает) получает нашу
    // папку из argv («Open with KaminIDE») или просто фокус — а мы выходим.
    // СТРОГО до probe::host::start(), иначе начнём отбирать порт у живого.
    // Even checking a folder from Explorer may wait for a disk.
    waiting::begin();
    let launch_folder = crate::win_integration::launch_folder();
    if crate::win_integration::forward_to_running_instance(launch_folder.as_deref()) {
        return true;
    }
    crate::win_integration::set_launch_folder(launch_folder);
    // Self-heal контекстного меню Explorer: фоном, reg.exe небыстрый.
    std::thread::spawn(crate::win_integration::register_context_menu);
    false
}

/// Отладочный запуск на рабочем столе владельца может не перехватывать фокус.
pub fn focus() -> bool {
    #[cfg(debug_assertions)]
    {
        !crate::native_acceptance::config::Config::from_env().no_activate
    }
    #[cfg(not(debug_assertions))]
    {
        true
    }
}
