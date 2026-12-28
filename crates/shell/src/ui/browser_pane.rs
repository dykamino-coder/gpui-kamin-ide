//! BrowserPane (Web-режим файловой панели): навбар (back/forward/reload +
//! адресная строка) над страницей CEF. Навигация — через `web::*`.

use gpui::prelude::*;
use gpui::{AnyElement, Entity, div, px};
use gpui_component::input::{Input, InputState};
use gpui_component::{Sizable as _, Size};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::rgba;
use crate::ui::icon::ui_icon;
use crate::ui::pane::{self, BUTTON, Face};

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

/// Навбар браузерной панели: кнопки навигации и адресная строка. Страницу
/// рисует CEF, поэтому действия идут через `web::*`.
#[cfg(windows)]
pub fn visual_frame(
    address: &Entity<InputState>,
    addr_focused: bool,
    p: &Palette,
    viewport: AnyElement,
) -> AnyElement {
    let addr = address.clone();
    let go = |id, icon, tip, run: fn(&str)| {
        pane::button(id, icon, tip, BUTTON, Face::Plain, p, move |_| {
            run("browser")
        })
    };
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
                .gap(px(2.0))
                .flex_shrink_0()
                .pt(px(m::SPACE_2))
                .pb(px(m::SPACE_2))
                .pl(px(9.0))
                .pr(px(m::SPACE_3))
                .child(go("br-back", "arrow-left", "Back", crate::web::go_back))
                .child(go(
                    "br-fwd",
                    "arrow-right",
                    "Forward",
                    crate::web::go_forward,
                ))
                .child(go("br-reload", "rotate-cw", "Reload", crate::web::reload))
                .child(
                    pane::field(addr_focused, p)
                        .flex_1()
                        .ml(px(6.0))
                        .on_key_down(move |ev: &gpui::KeyDownEvent, window, cx| {
                            if ev.keystroke.key.as_str() == "enter" {
                                let url = normalize_url(&addr.read(cx).value());
                                crate::web::navigate("browser", &url);
                                crate::web::focus_mounted_view("browser", window, cx);
                            }
                        })
                        .child(
                            ui_icon("globe", 14.0)
                                .flex_shrink_0()
                                .text_color(rgba(p.text_muted)),
                        )
                        .child(
                            div().flex_1().min_w(px(0.)).child(
                                Input::new(address)
                                    .appearance(false)
                                    .px(px(0.0))
                                    .with_size(Size::Size(px(m::FS_LINE / 0.875))),
                            ),
                        ),
                ),
        )
        .child(div().flex_1().min_h(px(0.)).flex().child(viewport))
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
