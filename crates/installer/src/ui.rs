//! The window of the installer in the look of the program: the shield, the name
//! and a thin line of progress. An ordinary start and /update show it, /S makes
//! no window at all.

use gpui::{
    App, AppContext as _, Bounds, Context, IntoElement, ParentElement, Render, Styled, Window,
    WindowBounds, WindowOptions, black, div, point, px, rgb, size,
};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};

/// Прогресс 0..100 и флаг завершения — установка идёт в фоновом потоке,
/// окно только рисует их раз в кадр.
pub static NOTICE: std::sync::OnceLock<String> = std::sync::OnceLock::new();
pub static DESTINATION: std::sync::OnceLock<String> = std::sync::OnceLock::new();
pub static PROGRESS: AtomicU8 = AtomicU8::new(0);
pub static DONE: AtomicBool = AtomicBool::new(false);
pub static FAILED: AtomicBool = AtomicBool::new(false);

pub fn set_progress(p: u8) {
    PROGRESS.store(p.min(100), Ordering::Relaxed);
}

struct Setup {
    version: String,
    shield: std::sync::Arc<gpui::Image>,
}

impl Render for Setup {
    fn render(&mut self, _w: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // Перерисовка раз в ~30мс, пока не готово — тянет полосу.
        if !DONE.load(Ordering::Relaxed) {
            cx.spawn(async move |this, cx| {
                cx.background_executor()
                    .timer(std::time::Duration::from_millis(30))
                    .await;
                let _ = this.update(cx, |_, cx| cx.notify());
            })
            .detach();
        }

        let pct = PROGRESS.load(Ordering::Relaxed).min(100);
        let failed = FAILED.load(Ordering::Relaxed);
        let done = DONE.load(Ordering::Relaxed);

        // The dark sheet, the thin line and the pill of the program's own look.
        let ink = rgb(0xf3f3f2);
        let ink_2 = rgb(0xacacb2);
        let ink_3 = rgb(0x84848c);

        let status = if failed {
            NOTICE
                .get()
                .cloned()
                .unwrap_or_else(|| "The installation did not finish".to_string())
        } else if done {
            NOTICE
                .get()
                .cloned()
                .unwrap_or_else(|| "Done. Starting KaminADE…".to_string())
        } else {
            format!("Installing… {pct}%")
        };

        div()
            .flex()
            .flex_col()
            .justify_center()
            .size_full()
            .bg(rgb(0x0c0c0e))
            .font_family("Geist")
            .px(px(36.0))
            .gap(px(22.0))
            .text_color(ink)
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(14.0))
                    .child(gpui::img(self.shield.clone()).size(px(44.0)))
                    .child(
                        div()
                            .flex()
                            .flex_col()
                            .gap(px(2.0))
                            .child(
                                div()
                                    .flex()
                                    .items_baseline()
                                    .gap(px(8.0))
                                    .child(
                                        div()
                                            .text_size(px(20.0))
                                            .font_weight(gpui::FontWeight(600.0))
                                            .child("KaminADE"),
                                    )
                                    .child(
                                        div()
                                            .text_size(px(13.0))
                                            .text_color(ink_3)
                                            .child(self.version.clone()),
                                    ),
                            )
                            .child(div().text_size(px(13.0)).text_color(ink_2).child(status)),
                    ),
            )
            .child(
                div()
                    .w_full()
                    .h(px(4.0))
                    .rounded(px(2.0))
                    .bg(rgb(0x202024))
                    .child(
                        div()
                            .h_full()
                            .rounded(px(2.0))
                            .w(gpui::relative(f32::from(pct) / 100.0))
                            .bg(if failed { rgb(0xff8080) } else { rgb(0xf4f3f0) }),
                    ),
            )
            .child(
                div()
                    .text_size(px(12.0))
                    .text_color(ink_3)
                    .truncate()
                    .child(
                        DESTINATION
                            .get()
                            .cloned()
                            .unwrap_or_else(|| "dykamino.studio".into()),
                    ),
            )
    }
}

/// Открыть окно и крутить цикл, пока установка не завершится. Возвращается
/// после закрытия окна (DONE выставляет фоновый поток → закрываем сами).
pub fn run_window(version: String) {
    let app = gpui_platform::application();
    app.run(move |cx: &mut App| {
        // Серые глифы, как до gpui-pre 0.3.8 (ClearType меняет вид всего текста
        // и не пишет альфу — в прозрачных слоях текст бы пропадал).
        cx.set_text_rendering_mode(gpui::TextRenderingMode::Grayscale);
        cx.text_system()
            .add_fonts(vec![std::borrow::Cow::Borrowed(
                include_bytes!("../../shell/assets/fonts/Geist-Variable.ttf").as_slice(),
            )])
            .expect("the font of the window");
        let win = size(px(440.0), px(210.0));
        // По центру основного дисплея.
        let bounds = cx
            .primary_display()
            .map(|d| {
                let db = d.bounds();
                Bounds {
                    origin: point(
                        db.origin.x + (db.size.width - win.width) / 2.0,
                        db.origin.y + (db.size.height - win.height) / 2.0,
                    ),
                    size: win,
                }
            })
            .unwrap_or(Bounds {
                origin: point(px(0.0), px(0.0)),
                size: win,
            });
        let opts = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            titlebar: None,
            is_movable: true,
            is_resizable: false, // фиксированный размер (запрос юзера)
            is_minimizable: false,
            window_min_size: Some(win),
            ..Default::default()
        };
        let _ = black();
        let handle = cx
            .open_window(opts, |_w, cx| {
                cx.new(|_| Setup {
                    version: version.clone(),
                    shield: std::sync::Arc::new(gpui::Image::from_bytes(
                        gpui::ImageFormat::Svg,
                        include_bytes!("../../shell/assets/icons/shield-dark.svg").to_vec(),
                    )),
                })
            })
            .expect("open setup window");

        // На передний план: gpui открывает окно без фокуса, и оно всплывало
        // ПОЗАДИ активного окна (Chrome) — «полосы не видно».
        let _ = handle.update(cx, |_, w, _| {
            w.activate_window();
        });

        // Фоновый сторож: закрываем окно после завершения, но НЕ раньше 1.8с
        // от старта — быстрая установка (прогретый кэш ~3с) иначе схлопывала
        // окно до того, как полосу успевали увидеть.
        let opened = std::time::Instant::now();
        cx.spawn(async move |cx| {
            loop {
                cx.background_executor()
                    .timer(std::time::Duration::from_millis(80))
                    .await;
                let ended = DONE.load(Ordering::Relaxed) || FAILED.load(Ordering::Relaxed);
                if ended && opened.elapsed() >= std::time::Duration::from_millis(1800) {
                    let delay = if NOTICE.get().is_some() {
                        cx.update(|cx| {
                            let _ = handle.update(cx, |_, w, _| w.activate_window());
                        });
                        12_000
                    } else {
                        700
                    };
                    cx.background_executor()
                        .timer(std::time::Duration::from_millis(delay))
                        .await;
                    cx.update(|cx| {
                        let _ = handle.update(cx, |_, w, _| w.remove_window());
                        cx.quit();
                    });
                    break;
                }
            }
        })
        .detach();
    });
}

/// Только для показа оставшихся имён. Решения об удалении уже приняты.
pub fn show_remaining(
    dir: &std::path::Path,
    me: &std::path::Path,
    silent: bool,
) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        let names = crate::preserve::remaining(dir, me)?;
        if silent {
            crate::steps::klog(&format!("Kept after uninstall: {}", names.join(", ")));
            return Ok(());
        }
        if !names.is_empty() {
            use windows::{
                Win32::UI::WindowsAndMessaging::{MB_OK, MessageBoxW},
                core::{HSTRING, w},
            };
            let msg = format!(
                "KaminADE removed. Kept files in {}:\n{}",
                dir.display(),
                names.join("\n")
            );
            // SAFETY: both strings live until the dialog closes.
            unsafe {
                let _ = MessageBoxW(None, &HSTRING::from(msg), w!("KaminADE"), MB_OK);
            }
        }
    }
    Ok(())
}
