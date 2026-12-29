//! Мышь окна: драг сплиттеров, плиток и чипов.

use crate::host_link::ShellEvent;
use crate::state::model::RootView;
use gpui::{Context, MouseMoveEvent, MouseUpEvent};
use kamin_metrics as m;

impl RootView {
    /// Мышь окна: драг сплиттеров, плиток и чипов.
    // Драг сплиттеров: движение/отпускание ловим на корне
    pub(crate) fn bind_mouse<E>(&self, root: E, cx: &mut Context<Self>) -> E
    where
        E: gpui::InteractiveElement,
    {
        let root =
            root.capture_any_mouse_down(|_, _, _| crate::web::frame_rhythm::input("input/down"));
        root.on_mouse_move(cx.listener(move |this, e: &MouseMoveEvent, window, cx| {
            crate::web::frame_rhythm::input("input/move");
            this.last_mouse = (f32::from(e.position.x), f32::from(e.position.y));
            if this
                .popovers
                .tooltip_blocked_at
                .is_some_and(|at| at != this.last_mouse)
            {
                this.popovers.tooltip_blocked_at = None;
                // A tooltip that came up while it was blocked reports itself again.
                cx.notify();
            }
            if this.drag.is_some() {
                let vw = f32::from(window.viewport_size().width);
                let vh = f32::from(window.viewport_size().height);
                let bh = vh - m::TITLEBAR_HEIGHT - m::STATUS_BAR_HEIGHT;
                this.drag_move(f32::from(e.position.x), f32::from(e.position.y), vw, bh);
                cx.notify();
            }
            if let Some(td) = this.ed.tab_drag.as_mut() {
                let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
                if !td.started && ((x - td.start.0).abs() >= 4.0 || (y - td.start.1).abs() >= 4.0) {
                    td.started = true;
                    cx.notify();
                }
            }
            if let Some(cd) = this.chip_drag.as_mut() {
                let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
                if !cd.started && ((x - cd.start.0).abs() >= 4.0 || (y - cd.start.1).abs() >= 4.0) {
                    cd.started = true;
                    cx.notify();
                }
            }
            if let Some(td) = this.tool_drag.as_mut() {
                let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
                td.pos = (x, y);
                if !td.started && ((x - td.start.0).abs() >= 4.0 || (y - td.start.1).abs() >= 4.0) {
                    td.started = true; // порог 4px (activity-dnd)
                }
                if td.started {
                    // Дроп-зона = ВСЯ карта панели (и её рейл/бар), а не
                    // только полоска табов (`activity-dnd.ts:22-31`)
                    use crate::activity::PanelSlot as S;
                    const ZONES: [(&str, crate::activity::PanelSlot); 9] = [
                        ("sidebar", S::Sidebar),
                        ("activity-bar", S::Sidebar),
                        ("main", S::Main),
                        ("main-bottom", S::MainBottom),
                        ("central-bottom", S::CentralBottom),
                        ("right-top", S::RightTop),
                        ("rail-right-top", S::RightTop),
                        ("right-bottom", S::RightBottom),
                        ("rail-right-bottom", S::RightBottom),
                    ];
                    let zone = ZONES
                        .iter()
                        .find(|(key, _)| crate::probe::registry::hit(key, x, y))
                        .map(|(_, s)| *s);
                    // Липкая цель: над зазором/чужой хромотой зона
                    // остаётся прежней, иначе дроп «мимо на пиксель»
                    // терял цель (`onMove`, «Sticky target»)
                    if let Some(zone) = zone
                        && Some(zone) != td.over
                    {
                        td.over = Some(zone);
                        td.over_index = None; // смена зоны → индекс невалиден
                    }
                    cx.notify();
                }
            }
        }))
        .on_mouse_up(
            gpui::MouseButton::Left,
            cx.listener(move |this, _e: &MouseUpEvent, window, cx| {
                let resized = this.drag.is_some();
                this.end_drag();
                // Доводчик после перетаскивания: через 150мс кадр, на
                // котором размер «замер», — страница подгонит свой размер.
                if resized {
                    cx.spawn_in(window, async move |view, cx| {
                        cx.background_executor()
                            .timer(std::time::Duration::from_millis(150))
                            .await;
                        let _ = view.update_in(cx, |_, window, _| window.refresh());
                    })
                    .detach();
                }
                // A press arrives as an event. A release handled at once would
                // overtake it on a busy window: the click would be lost and the
                // press would hold what no button holds.
                let _ = this.tx.try_send(ShellEvent::PressReleased);
                cx.notify();
            }),
        )
        // Раньше адресата нажатия: кнопки и страница забирают его себе.
        .capture_any_mouse_down(cx.listener(|this, e: &gpui::MouseDownEvent, _, cx| {
            let (x, y) = (f32::from(e.position.x), f32::from(e.position.y));
            this.last_mouse = (x, y);
            this.popovers.tooltip_blocked_at = Some((x, y));
            let hid_tooltip = this.tooltip_live.take().is_some();
            if this.press_outside(x, y) || hid_tooltip {
                cx.notify();
            }
        }))
    }
}
