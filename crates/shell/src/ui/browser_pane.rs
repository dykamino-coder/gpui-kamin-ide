//! BrowserPane (Web-режим файловой панели): навбар (back/forward/reload +
//! адресная строка) над страницей CEF. Навигация — через `web::*`.

use gpui::prelude::*;
use gpui::{AnyElement, App, Entity, div, px};
use gpui_component::input::{Input, InputState};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::{rgba, tint};
use crate::ui::activate::Activate;
use crate::ui::icon::codicon;

const ARROW_LEFT: &str = "\u{ea9b}";
const ARROW_RIGHT: &str = "\u{ea9c}";
const REFRESH: &str = "\u{eb37}";

/// Ввод адресной строки → адрес: схема как есть, имя узла → протокол по
/// правилам браузера, остальное → поиск.
pub fn normalize_url(input: &str) -> String {
    let v = input.trim();
    if v.is_empty() {
        return "about:blank".into();
    }
    if v.contains("://") || v.starts_with("about:") {
        return v.to_string();
    }
    let host = v.split(['/', '?', '#']).next().unwrap_or(v);
    let (name, port) = match host.rsplit_once(':') {
        Some((name, port)) if port.parse::<u16>().is_ok() => (name, true),
        _ => (host, false),
    };
    // Местным серверам сертификат взять негде — им http, как в браузерах.
    let local = name.eq_ignore_ascii_case("localhost")
        || name.to_ascii_lowercase().ends_with(".localhost")
        || name.parse::<std::net::Ipv4Addr>().is_ok()
        || (name.starts_with('[') && name.ends_with(']'));
    if v.contains(char::is_whitespace) {
        return search(v);
    }
    if local || (port && !name.contains('.')) {
        return format!("http://{v}");
    }
    if name.contains('.') {
        return format!("https://{v}");
    }
    search(v)
}

fn search(query: &str) -> String {
    use std::fmt::Write as _;
    let mut url = String::from("https://www.google.com/search?q=");
    for byte in query.bytes() {
        match byte {
            b' ' => url.push('+'),
            b'-' | b'_' | b'.' | b'~' => url.push(byte as char),
            _ if byte.is_ascii_alphanumeric() => url.push(byte as char),
            _ => {
                let _ = write!(url, "%{byte:02X}");
            }
        }
    }
    url
}

fn nav_btn(
    id: &'static str,
    glyph: &'static str,
    tip: &'static str,
    p: &Palette,
    on_click: impl Fn(&mut App) + 'static,
) -> AnyElement {
    // .navBtn:hover — bg-surface-hover (не tint text-primary)
    let hover = rgba(p.bg_surface_hover);
    let b = div()
        .id(id)
        .w(px(26.0))
        .h(px(26.0))
        .flex()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_SM))
        .text_color(rgba(p.text_secondary))
        .cursor_pointer()
        .hover(move |s| s.bg(hover).text_color(rgba(p.text_primary)))
        .tooltip(crate::ui::tooltip::tooltip(tip))
        .on_press(move |_, cx| on_click(cx))
        // codicon базовые 16
        .child(codicon(glyph, 16.0));
    crate::ui::focus_ring::focusable(
        b,
        &format!("nav:{id}"),
        m::RADIUS_SM,
        rgba(p.accent_primary),
    )
    .into_any_element()
}

/// Навбар браузерной панели: адресная строка и кнопки навигации. Страницу
/// рисует CEF, поэтому действия идут через `web::*`.
#[cfg(windows)]
pub fn visual_frame(
    address: &Entity<InputState>,
    addr_focused: bool,
    p: &Palette,
    viewport: AnyElement,
) -> AnyElement {
    let addr = address.clone();
    div()
        .id("browser-pane")
        .flex_1()
        .min_h(px(0.))
        .flex()
        .flex_col()
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(m::SPACE_1))
                .flex_shrink_0()
                .py(px(4.0))
                .px(px(6.0))
                .on_mouse_down(gpui::MouseButton::Left, |_, _, _| {
                    // Фокус вернётся хосту сам: страница живёт элементом кадра.
                })
                .child(nav_btn("br-back", ARROW_LEFT, "Back", p, |_| {
                    crate::web::go_back("browser");
                }))
                .child(nav_btn("br-fwd", ARROW_RIGHT, "Forward", p, |_| {
                    crate::web::go_forward("browser");
                }))
                .child(nav_btn("br-reload", REFRESH, "Reload", p, |_| {
                    crate::web::reload("browser");
                }))
                .child(
                    div()
                        .flex_1()
                        .min_w(px(0.))
                        .px(px(10.0))
                        .h(px(26.0))
                        .flex()
                        .items_center()
                        .rounded(px(m::RADIUS_SM))
                        .bg(rgba(p.bg_base))
                        .border_1()
                        .border_color(if addr_focused {
                            rgba(p.accent_primary)
                        } else {
                            tint(rgba(p.text_primary), 0.06)
                        })
                        .text_size(px(m::FS_SM))
                        .text_color(rgba(p.text_primary))
                        .on_key_down(move |ev: &gpui::KeyDownEvent, window, cx| {
                            if ev.keystroke.key.as_str() == "enter" {
                                let url = normalize_url(&addr.read(cx).value());
                                crate::web::navigate("browser", &url);
                                crate::web::focus_mounted_view("browser", window, cx);
                            }
                        })
                        .child(Input::new(address).appearance(false)),
                ),
        )
        .child(
            div()
                .flex_1()
                .min_h(px(0.))
                .flex()
                // Подложку под догоняющий relayout даёт backdrop-визуал
                // (dcomp, ниже вебвью) — фон тут НЕЛЬЗЯ: зона должна быть
                // прозрачной «дырой» в кадре gpui
                .child(viewport),
        )
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::normalize_url;

    #[test]
    fn addresses_keep_their_scheme_and_local_servers_get_http() {
        for (input, url) in [
            ("https://a.org/x y", "https://a.org/x y"),
            ("about:blank", "about:blank"),
            ("example.org/a?b=1", "https://example.org/a?b=1"),
            ("example.org:8443", "https://example.org:8443"),
            ("localhost:3000/app", "http://localhost:3000/app"),
            ("127.0.0.1:8080", "http://127.0.0.1:8080"),
            ("[::1]:8080", "http://[::1]:8080"),
            ("server:9000", "http://server:9000"),
        ] {
            assert_eq!(normalize_url(input), url);
        }
    }

    #[test]
    fn a_search_survives_symbols_that_mean_something_in_an_address() {
        assert_eq!(
            normalize_url("c++ a&b #1"),
            "https://www.google.com/search?q=c%2B%2B+a%26b+%231"
        );
        assert_eq!(
            normalize_url("мир"),
            "https://www.google.com/search?q=%D0%BC%D0%B8%D1%80"
        );
    }
}
