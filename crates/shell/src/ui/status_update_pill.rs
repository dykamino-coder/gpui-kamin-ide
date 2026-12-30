//! Пилюля апдейта в статус-баре: «Update X» и прогресс установки.

use crate::events::CzEvent;
use gpui::prelude::*;
use gpui::{div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::icon::ui_icon;
use crate::ui::motion::glide::Ground;
use crate::ui::status::item::{SIDE, STATUS, control};

/// `ver` — версия из манифеста, `version` — текущая; `downloading` —
/// (скачано, всего) во время установки.
pub(crate) fn update_pill(
    ver: &str,
    downloading: Option<(u64, Option<u64>)>,
    version: &str,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> gpui::AnyElement {
    let pill = div()
        .id("update-pill")
        .flex()
        .items_center()
        .h(px(22.0))
        .mx(px(SIDE - 2.0))
        .px(px(10.0))
        .rounded(px(7.0))
        .bg(tint(rgba(p.accent_primary), 0.16))
        .text_color(rgba(p.accent_primary))
        .font_weight(gpui::FontWeight(560.0))
        .tooltip(crate::ui::tooltip::tooltip(match downloading {
            Some(_) => "Downloading the KaminADE update…".to_string(),
            None => format!("Update to KaminADE {ver} — you have {version}"),
        }))
        .when(downloading.is_some(), |d| d.relative().overflow_hidden())
        .when_some(downloading, |d, (done, total)| {
            let frac = match total {
                Some(t) if t > 0 => (done as f32 / t as f32).clamp(0.0, 1.0),
                // Размер неизвестен — полная заливка .5, как
                // indeterminate у оригинала
                _ => 1.0,
            };
            d.child(
                div()
                    .absolute()
                    .top_0()
                    .bottom_0()
                    .left_0()
                    .w(gpui::relative(frac))
                    .bg(tint(rgba(p.accent_primary), 0.32))
                    .when(total.is_none(), |f| f.opacity(0.5)),
            )
        })
        .child(
            // `.progressLabel { position: relative; gap: 6 }` существует
            // ТОЛЬКО при закачке; в состоянии «доступен апдейт» глиф и
            // текст лежат прямо в `.item { gap: 4 }`
            div()
                .relative()
                .flex()
                .items_center()
                .gap(px(if downloading.is_some() {
                    6.0
                } else {
                    m::SPACE_1
                }))
                .child(ui_icon("download", 14.0).text_color(rgba(p.accent_primary)))
                .child(match downloading {
                    Some((done, Some(total))) if total > 0 => {
                        format!("Updating {}%", (done * 100 / total).min(100))
                    }
                    Some((done, _)) => {
                        format!("Updating {:.1} MB", done as f64 / 1024.0 / 1024.0)
                    }
                    None => format!("Update {ver}"),
                }),
        );
    let id = "update-pill";
    if downloading.is_some() {
        return control(STATUS, pill, id, Ground::Own, p, None);
    }
    let tx = tx.clone();
    // Composite the moving highlight under the existing accent fill.
    let hover = tint(rgba(p.accent_primary), (0.26 - 0.16) / (1.0 - 0.16));
    control(
        STATUS,
        pill,
        id,
        Ground::Hover(hover),
        p,
        Some(Box::new(move || {
            let _ = tx.try_send(ShellEvent::Cz(CzEvent::StartUpdateInstall));
        })),
    )
}
