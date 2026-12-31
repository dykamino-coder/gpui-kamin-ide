//! Метрики кадра: размеры вьюпорта и производные ширины колонок.
//!
//! Включает побочные эффекты (масштабирование
//! колонок при смене ширины окна и починку инварианта слотов).

use crate::state::model::RootView;
use gpui::Window;
use kamin_metrics as m;

/// The least width of the right column with its strip in a narrow window.
pub(crate) const RIGHT_NARROW: f32 = 190.0 + m::RIGHT_RAIL_WIDTH;

/// Размеры кадра, от которых зависит раскладка.
pub(crate) struct Metrics {
    pub viewport_w: f32,
    pub viewport_h: f32,
    pub sidebar_w: f32,
    pub file_w: f32,
    pub right_w: f32,
    pub main_split: f32,
    pub file_bottom_px: f32,
}

impl RootView {
    pub(crate) fn frame_metrics(&mut self, window: &mut Window) -> Metrics {
        self.style.size.apply(window);
        #[cfg(windows)]
        crate::probe::input::record_scale(window.scale_factor());
        let viewport_w = f32::from(window.viewport_size().width);
        let viewport_h = f32::from(window.viewport_size().height);
        self.main_viewport = (viewport_w, viewport_h);
        // Инвариант «active ∈ pinned» по всем слотам: без него застрявший в
        // persist чужой id рисовал заглушку несуществующего тула
        for slot in crate::activity::PanelSlot::ALL {
            self.activity.repair(slot);
        }
        // Активный тул сайдбара живёт в МОДЕЛИ: перенос drag'ом и пин из
        // пикера меняют её напрямую, а подсветка плитки и резолвер тела
        // читали отдельное поле — после дропа тело переключалось на
        // принесённый тул, а подсвеченной оставалась прежняя плитка.
        if let Some(active) = self
            .activity
            .state(crate::activity::PanelSlot::Sidebar)
            .active
            .clone()
        {
            let id = crate::activity::static_id(&active);
            if id != self.sidebar_activity {
                self.sidebar_activity = id;
            }
        }
        // Ресайз ОКНА → viewport adapter (`layout-autosave.ts:176-206`).
        // Пол вьюпорта: свёрнутое окно рапортует крошечные размеры,
        // и обработка такого кадра схлопывает размеры из
        // ratio и ОТРАВЛЯЕТ базу фактора — на восстановлении колонки
        // взрываются. Ниже пола адаптер не работает вовсе
        let visible = window.is_visible();
        if !visible {
            self.viewport_settle = None;
        }
        if visible && viewport_w >= m::VIEWPORT_MIN_FLOOR_W {
            if viewport_h >= m::VIEWPORT_MIN_FLOOR_H {
                self.first_panel_widths(viewport_w);
            }
            self.right_fits(viewport_w);
        }
        let settled = visible
            && match self.viewport_settle {
                // Ширина ещё меняется — перезапускаем отсчёт
                Some((w, _)) if (w - viewport_w).abs() > 0.5 => {
                    self.viewport_settle = Some((viewport_w, std::time::Instant::now()));
                    crate::web::diag_why::tick("frame-request/metrics");
                    window.request_animation_frame();
                    false
                }
                Some((_, at)) => {
                    let done = at.elapsed() >= m::RESIZE_SETTLE;
                    if !done {
                        // Кадров после остановки ресайза может не быть вовсе —
                        // сами просим следующий, иначе «устоявшийся» размер
                        // никогда не наступит
                        crate::web::diag_why::tick("frame-request/metrics");
                        window.request_animation_frame();
                    }
                    done
                }
                None => {
                    self.viewport_settle = Some((viewport_w, std::time::Instant::now()));
                    crate::web::diag_why::tick("frame-request/metrics");
                    window.request_animation_frame();
                    false
                }
            };
        if settled
            && viewport_w >= m::VIEWPORT_MIN_FLOOR_W
            && viewport_h >= m::VIEWPORT_MIN_FLOOR_H
            && (viewport_w - self.panel_scale.current).abs() > 0.5
        {
            self.settle_panel_widths(viewport_w);
        }
        let file_w = self
            .file_w_live
            .unwrap_or_else(|| {
                m::layout_math::width_from_ratio(
                    self.layout.file_panel_width_ratio as f32,
                    m::PANEL_MIN_SIZE,
                    viewport_w,
                )
            })
            .round();
        let (sidebar_w, right_w) = self.panel_widths();
        let sidebar_w = crate::ui::titlebar::sidebar_width(viewport_w, sidebar_w);
        let main_split =
            (self.layout.main_split as f32).clamp(m::MAIN_SPLIT_MIN, m::MAIN_SPLIT_MAX);
        let bottom_ratio = (self.layout.file_panel_bottom_height_ratio as f32)
            .clamp(m::BOTTOM_RATIO_MIN, m::BOTTOM_RATIO_MAX);
        // Ведущий размер — ВЫСОТА НИЖНЕЙ КАРТЫ в пикселях, как у оригинала
        // (`FilePanel.tsx:145`: `max(100, round(ratio · innerHeight))`),
        // а верх получает остаток. Доля от body_h давала недобор ~37 px
        // и минимум 83 вместо 100.
        let file_bottom_px = (bottom_ratio * viewport_h)
            .round()
            .max(m::BOTTOM_PANE_MIN_HEIGHT)
            .min(
                (m::body_height(viewport_h) - m::gap() - m::BOTTOM_PANE_MIN_HEIGHT)
                    .max(m::BOTTOM_PANE_MIN_HEIGHT),
            );

        // Нет активной сессии → welcome ВНУТРИ main-карты (чат без сессии),
        Metrics {
            viewport_w,
            viewport_h,
            sidebar_w,
            file_w,
            right_w,
            main_split,
            file_bottom_px,
        }
    }
}

#[derive(Default)]
pub(crate) struct PanelScale {
    initial: f32,
    current: f32,
}

impl RootView {
    fn settle_panel_widths(&mut self, width: f32) {
        if self.panel_scale.initial == 0.0 {
            self.panel_scale.initial = width;
        }
        self.panel_scale.current = width;
        self.remember_panel_origin();
        self.file_w_live = None;
    }

    /// The window opens at its size. The panels take their share of it in the
    /// very first frame: after `RESIZE_SETTLE` everything beside them would move.
    fn first_panel_widths(&mut self, width: f32) {
        if self.panel_scale.current == 0.0
            && self
                .layout
                .panel_viewport_width_px
                .is_some_and(|w| w.is_finite() && w > 1.)
        {
            self.settle_panel_widths(width);
        }
    }

    pub(super) fn remember_panel_origin(&mut self) {
        // Old snapshots have no reference width. Every legacy session in
        // this window starts from its first stable, non-minimized size.
        if self.panel_scale.initial > 0.0
            && !self
                .layout
                .panel_viewport_width_px
                .is_some_and(|w| w.is_finite() && w > 1.0)
        {
            self.layout.panel_viewport_width_px = Some(f64::from(self.panel_scale.initial));
        }
    }

    fn panel_factor(&self) -> f64 {
        let from = self
            .layout
            .panel_viewport_width_px
            .filter(|w| w.is_finite() && *w > 1.0)
            .unwrap_or(f64::from(self.panel_scale.initial));
        let current = f64::from(self.panel_scale.current);
        if current > 0.0 && from > 0.0 {
            current / from
        } else {
            1.
        }
    }
    pub(crate) fn panel_widths(&self) -> (f32, f32) {
        let factor = self.panel_factor();
        let right_min = if self.right_is_narrow() {
            RIGHT_NARROW
        } else {
            m::PANEL_MIN_SIZE
        };
        let px = |saved: f64, min: f32| ((saved * factor).round() as f32).max(min);
        (
            px(self.layout.sidebar_width_px, m::SIDEBAR_MIN_WIDTH),
            px(self.layout.right_panel_width_px, right_min),
        )
    }

    pub(super) fn begin_panel_resize(&mut self, width: f32) {
        if self.panel_scale.initial == 0.0 || width < m::VIEWPORT_MIN_FLOOR_W {
            return;
        }
        self.panel_scale.current = width;
        // Keep the other panel proportional even if it currently hits its floor.
        let factor = self.panel_factor();
        self.layout.sidebar_width_px *= factor;
        self.layout.right_panel_width_px *= factor;
        self.layout.panel_viewport_width_px = Some(f64::from(width));
    }
}
#[cfg(test)]
mod tests;
