//! Мышь окна: драг сплиттеров, плиток и чипов.

use crate::host_link::ShellEvent;
use crate::state::drag::move_item;
use crate::state::model::RootView;
use gpui::{Context, MouseMoveEvent, MouseUpEvent, Window};
use kamin_metrics as m;

impl RootView {
    /// Мышь окна: драг сплиттеров, плиток и чипов.
    // Драг сплиттеров: движение/отпускание ловим на корне
    pub(crate) fn bind_mouse<E>(&self, root: E, _window: &mut Window, cx: &mut Context<Self>) -> E
    where
        E: gpui::InteractiveElement,
    {
        let root =
            root.capture_any_mouse_down(|_, _, _| crate::web::frame_rhythm::input("input/down"));
        root.on_mouse_move(cx.listener(move |this, e: &MouseMoveEvent, window, cx| {
            crate::web::frame_rhythm::input("input/move");
            this.last_mouse = (f32::from(e.position.x), f32::from(e.position.y));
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
                this.end_drag();
                // Доводчик после перетаскивания: через 150мс кадр, на
                // котором размер «замер», — страница подгонит свой размер.
                {
                    cx.spawn_in(window, async move |view, cx| {
                        cx.background_executor()
                            .timer(std::time::Duration::from_millis(150))
                            .await;
                        let _ = view.update_in(cx, |_, window, _| window.refresh());
                    })
                    .detach();
                }
                this.commit_chip_drag();
                if let Some(td) = this.ed.tab_drag.take() {
                    if !td.started {
                        // Клик без драга = выбор таба
                        if td.src < this.ed.editor_tabs.len() {
                            this.ed.editor_active = td.src;
                        }
                    } else if let Some(over) = td.over
                            && td.src < this.ed.editor_tabs.len()
                            // `over == from || over == from + 1` — перестановка
                            // никуда не двигает (`FileViewerTabs.tsx:117`)
                            && over != td.src
                            && over != td.src + 1
                            // `over == len` — вставка ПОСЛЕ последнего
                            && over <= this.ed.editor_tabs.len()
                    {
                        // `next.splice(over > from ? over − 1 : over, …)`
                        // (`FileViewerTabs.tsx:98-100`): после удаления
                        // элемента индексы правее сдвигаются на 1
                        let dst = if over > td.src { over - 1 } else { over };
                        // Активный таб следует за содержимым
                        let active_path = this.ed.editor_tabs[this.ed.editor_active].path.clone();
                        move_item(&mut this.ed.editor_tabs, td.src, dst);
                        if let Some(i) = this
                            .ed
                            .editor_tabs
                            .iter()
                            .position(|t| t.path == active_path)
                        {
                            this.ed.editor_active = i;
                        }
                        // Инвариант pinned-first после ручного reorder
                        this.sort_tabs_pinned_first();
                    }
                }
                if let Some(td) = this.tool_drag.take() {
                    if td.started {
                        if let Some(dst) = td.over {
                            // Индекс вставки. Компенсацию «src уехал влево»
                            // делает САМА модель (`move_activity`
                            // вычитает 1 при `dst_index > from`) — второй
                            // раз здесь её делать нельзя: reorder внутри
                            // слота промахивался на одну позицию.
                            let idx = td.over_index.unwrap_or(usize::MAX);
                            // Дроп «на своё место» (перед собой или сразу
                            // после) — не перемещение: подсветку мы уже
                            // гасили, а движение всё равно выполнялось
                            // (`activity-dnd.ts:68-72`, `:97`).
                            let self_drop = dst == td.src
                                && idx != usize::MAX
                                && this
                                    .tab_index_of(td.src, &td.id)
                                    .is_some_and(|from| idx == from || idx == from + 1);
                            if !self_drop {
                                this.activity.move_activity(td.src, &td.id, dst, idx);
                            }
                        }
                    } else {
                        // Клик без драга = активация плитки
                        // (`activity-dnd.ts:88-100` → `activateActivity`).
                        // ВАЖНО: у сайдбара тело читает `sidebar_activity`
                        // и выход из Customize делает `ActivityClicked` —
                        // одного `set_active` мало (плитка переставала
                        // переключать сайдбар).
                        if td.src == crate::activity::PanelSlot::Sidebar {
                            let id = crate::activity::static_id(&td.id);
                            let _ = this.tx.try_send(ShellEvent::ActivityClicked(id));
                        } else {
                            // A rail stays on screen while its panel is hidden;
                            // clicking a tool there shows the panel with it.
                            let patch = crate::layout_visibility::activate_from_rail(
                                &mut this.activity,
                                &mut this.layout,
                                td.src,
                                &td.id,
                            );
                            this.persist_layout_patch(patch);
                        }
                    }
                    this.save_activity();
                }
                cx.notify();
            }),
        )
        // Раньше адресата нажатия: кнопки и страница забирают его себе.
        .capture_any_mouse_down(cx.listener(|this, e: &gpui::MouseDownEvent, _, cx| {
            if this.press_outside(f32::from(e.position.x), f32::from(e.position.y)) {
                cx.notify();
            }
        }))
    }
}
