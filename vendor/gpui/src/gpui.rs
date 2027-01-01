#![doc = include_str!("../README.md")]
#![warn(missing_docs)]
#![allow(clippy::type_complexity)] // Not useful, GPUI makes heavy use of callbacks

pub extern crate accesskit;
pub extern crate http_client;
#[cfg(any(test, feature = "test-support"))]
pub extern crate proptest;
/// Subsecond entry points for hot-patching callbacks outside GPUI's render boundaries.
#[cfg(all(
    feature = "hot-reload",
    any(
        target_os = "macos",
        target_os = "linux",
        target_os = "windows",
        target_os = "ios"
    )
))]
pub extern crate subsecond;

extern crate self as gpui;

pub mod colors;
pub mod prelude;
pub mod profiler;

#[macro_use]
mod action;
mod app;
mod arena;
mod asset_cache;
mod heap_report;
mod assets;
mod bounds_tree;
mod plane_bsp;
mod color;
/// KaminIDE patch (INC-2026-0001, диагностика): КТО делает окно грязным —
/// место в исходниках вызова notify/refresh/on_next_frame (`#[track_caller]`).
/// Без этого 60 кадров/с без кадров CEF, ввода и известных анимаций в логе
/// не к чему привязать.
pub mod dirty_sources {
    use std::collections::HashMap;
    use std::panic::Location;
    use std::sync::{LazyLock, Mutex};

    type Key = (&'static str, u32, &'static str);
    static SOURCES: LazyLock<Mutex<HashMap<Key, u32>>> = LazyLock::new(Default::default);

    /// Учесть один заказ перерисовки из `loc`.
    pub fn note(kind: &'static str, loc: &'static Location<'static>) {
        if let Ok(mut map) = SOURCES.lock() {
            *map.entry((loc.file(), loc.line(), kind)).or_default() += 1;
        }
        trace::push(kind, loc);
    }

    /// Bounded frame events shared by diagnostic readers.
    pub mod trace;

    /// Топ-`n` мест за период; счётчики обнуляются.
    pub fn take_top(n: usize) -> Vec<(String, u32)> {
        let Ok(mut map) = SOURCES.lock() else {
            return Vec::new();
        };
        let mut top: Vec<(String, u32)> = map
            .drain()
            .map(|((file, line, kind), count)| {
                let parts: Vec<&str> = file.split(['/', '\\']).collect();
                let short = parts[parts.len().saturating_sub(3)..].join("/");
                (format!("{kind}@{short}:{line}"), count)
            })
            .collect();
        top.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        top.truncate(n);
        top
    }
}

/// KaminIDE patch: which task or message held the foreground thread.
pub mod foreground_hold;
/// KaminIDE patch (INC-2026-0001, диагностика): цена кадра по видам пачек —
/// число примитивов, площадь в пикселях и GPU-время (пишет рендерер
/// платформы, читает секундная сводка приложения).
pub mod batch_cost;

/// KaminIDE patch: счётчики стоимости кадра. Приложение печатает их в свою
/// секундную сводку — без них «фриз» не отличить от «кадр дорогой»
/// (`plan/101-cef.md`, Ф6).
pub mod frame_perf {
    use std::sync::atomic::AtomicU32;

    /// Время layout+prepaint+paint (построение сцены), мкс.
    pub static DRAW_US: AtomicU32 = AtomicU32::new(0);
    /// Время презента (отправка сцены на ГПУ и Commit), мкс.
    pub static PRESENT_US: AtomicU32 = AtomicU32::new(0);
    /// KaminIDE patch (BR-31A): из них внутри вызова `Present` свапчейна, мкс.
    pub static SWAP_US: AtomicU32 = AtomicU32::new(0);
    /// KaminIDE patch (BR-31A): кадров не отдано компоузеру (гейт или
    /// `Present` без ожидания); их презентует следующая отрисовка.
    pub static DROPPED_FRAMES: AtomicU32 = AtomicU32::new(0);
    /// Сколько кадров окна сложилось за период.
    pub static FRAMES: AtomicU32 = AtomicU32::new(0);
    /// Время фазы prepaint (раскладка), мкс.
    pub static PREPAINT_US: AtomicU32 = AtomicU32::new(0);
    /// Время построения карты попаданий мыши, мкс.
    pub static HITTEST_US: AtomicU32 = AtomicU32::new(0);
    /// Время фазы paint (сбор примитивов), мкс.
    pub static PAINT_US: AtomicU32 = AtomicU32::new(0);
    /// KaminIDE patch: closing a drawn frame after paint (frame layouts
    /// released, layout engine and text system frame ends, `Frame::finish`), µs.
    pub static FINISH_US: AtomicU32 = AtomicU32::new(0);
    /// KaminIDE patch: the frame damage against the last drawn scene, the
    /// scroll step that may move it included (`scene::damage`), µs.
    pub static DAMAGE_US: AtomicU32 = AtomicU32::new(0);
    /// Узлов раскладки заведено за период.
    pub static LAYOUT_NODES: AtomicU32 = AtomicU32::new(0);
    /// Вызовов `compute_layout` (полных проходов раскладки) за период.
    pub static LAYOUT_RUNS: AtomicU32 = AtomicU32::new(0);
    /// Замеров содержимого (текст, чужие элементы) за период.
    pub static LAYOUT_MEASURES: AtomicU32 = AtomicU32::new(0);
    /// Время внутри самого taffy (`compute_layout`), мкс.
    pub static TAFFY_US: AtomicU32 = AtomicU32::new(0);
    /// Время внутри замеров содержимого, мкс.
    pub static MEASURE_US: AtomicU32 = AtomicU32::new(0);
    /// Кэшированных вью переиграно (не считалось заново) за период.
    pub static REUSED_VIEWS: AtomicU32 = AtomicU32::new(0);
    /// KaminIDE patch: frames that rendered and laid out the window root.
    pub static ROOT_LAYOUTS: AtomicU32 = AtomicU32::new(0);
    /// KaminIDE patch: frames that kept the root and redrew only isolated views.
    pub static ISOLATED_FRAMES: AtomicU32 = AtomicU32::new(0);
    /// KaminIDE patch: frames that only moved live parts of the drawn one.
    pub static LIVE_FRAMES: AtomicU32 = AtomicU32::new(0);
    // KaminIDE patch (#76): промахи/попадания line-layout-кэша — диагноз
    // «пере-шейпинг текста каждый кадр» (prepaint 65-70мкс/узел).
    /// Строк ЗАШЕЙПЛЕНО заново (промах кэша) за период.
    pub static SHAPED_LINES: AtomicU32 = AtomicU32::new(0);
    /// Строк взято из кэша (текущий или прошлый кадр) за период.
    pub static CACHED_LINES: AtomicU32 = AtomicU32::new(0);
    /// Время шейпинга (промахов), мкс.
    pub static SHAPE_US: AtomicU32 = AtomicU32::new(0);
}
// KaminIDE patch (#76): наружу для диаг-строки шелла.
pub mod prepaint_prof;
mod instrumentation;
pub use instrumentation::*;
mod element;
mod paint_traversal;
pub use paint_traversal::*;
mod elements;
mod executor;
mod geometry;
mod gestures;
mod global;
mod input;
mod inspector;
mod interactive;
mod key_dispatch;
mod keymap;
mod path_builder;
mod platform;
mod platform_scheduler;
mod scene;
mod shared_uri;
mod spring;
mod style;
mod styled;
mod subscription;
mod svg_renderer;
mod tab_stop;
/// KaminIDE patch: GPU readback of drawn frames (WPT runner).
pub mod frame_capture;
/// KaminIDE patch: solved layouts kept as data and served by identity.
mod solved;
mod taffy;
mod text_system;
mod util;
mod view;
mod window;

#[cfg(feature = "profiler")]
mod debug_overlay;
#[cfg(feature = "profiler")]
pub use debug_overlay::*;

#[cfg(gpui_hot_reload)]
mod hot_reload;
#[cfg(any(
    test,
    target_os = "windows",
    target_os = "linux",
    target_family = "wasm",
    feature = "test-support",
    feature = "bench-support"
))]
pub mod queue;

#[cfg(any(test, feature = "bench-support"))]
pub mod randomized_element_tree;

#[cfg(any(test, feature = "test-support", feature = "bench-support"))]
mod bench;
#[cfg(any(test, feature = "test-support", feature = "bench-support"))]
mod seeds;
#[cfg(any(test, feature = "test-support", feature = "bench-support"))]
pub use seeds::calculate_seeds;

#[cfg(any(test, feature = "test-support"))]
pub mod test;
#[cfg(any(test, feature = "test-support"))]
pub use test::*;

/// Do not touch, here be dragons for use by gpui_macros and such.
#[doc(hidden)]
pub mod private {
    pub use anyhow;
    #[cfg(feature = "bench-support")]
    pub use criterion;
    pub use inventory;
    pub use rand;
    pub use schemars;
    pub use serde;
    pub use serde_json;
}

#[cfg(any(target_os = "windows", target_os = "linux", target_family = "wasm"))]
pub use queue::{PriorityQueueReceiver, PriorityQueueSender};

pub use accesskit::{Action as AccessibleAction, Orientation, Role, Toggled};
pub use action::*;
pub use anyhow::Result;
pub use app::*;
pub use asset_cache::*;
pub use assets::*;
pub use color::*;
pub use element::*;
pub use elements::*;
pub use executor::*;
pub use geometry::*;
pub use gestures::*;
pub use global::*;
pub use gpui_macros::{
    AppContext, IntoElement, Render, VisualContext, bench, property_test, register_action, test,
};
pub use gpui_shared_string::*;
pub use gpui_util::arc_cow::ArcCow;
pub use gpui_util::ResultExt;
pub use input::*;
pub use inspector::*;
pub use interactive::*;
pub use keymap::*;
pub use path_builder::*;
pub use platform::*;
pub use profiler::*;
pub use refineable::*;
pub use scene::*;
pub use shared_uri::*;
pub use spring::*;
pub use style::*;
pub use styled::*;
pub use subscription::*;
pub use svg_renderer::*;
// KaminIDE patch: растеризация SVG из строки — нужна крейту разметки (функции
// модуля публичны и попадают в glob выше); FontStretch и замер — для html.
pub use text_system::FontStretch;
pub use solved::{
    LayoutIdentity, LayoutWork, LeafOutputs, SolvedLayout, SolvedMode, enter_layout_identity, layout_work,
    solved_layout_measure, take_solved_misses, with_layout_identity,
};
pub use taffy::{AvailableSpace, FinalLayout, FlexItemLayout, FlexLayout, FlexLineLayout, LayoutEpoch, LayoutId, LayoutMeasurement, LayoutSpace, LayoutTreeId, CompactMeasure, Measure, MeasuredBox, MeasuredContent, MeasuredStaticPosition, RowItemBaseline, LineFit};
pub use text_system::*;
pub use util::{FutureExt, Timeout};
pub use view::*;
pub use heap_report::HeapSink;
pub use window::*;

#[cfg(not(target_family = "wasm"))]
pub use pollster::block_on;

pub(crate) use arena::*;
pub(crate) use platform_scheduler::PlatformScheduler;
pub(crate) use tab_stop::*;

use std::{any::Any, future::Future};

use key_dispatch::*;

mod seal {
    /// A mechanism for restricting implementations of a trait to only those in GPUI.
    /// See: <https://predr.ag/blog/definitive-guide-to-sealed-traits-in-rust/>
    pub trait Sealed {}
}

/// The context trait, allows the different contexts in GPUI to be used
/// interchangeably for certain operations.
pub trait AppContext {
    /// Create a new entity in the app context.
    #[expect(
        clippy::wrong_self_convention,
        reason = "`App::new` is an ubiquitous function for creating entities"
    )]
    fn new<T: 'static>(&mut self, build_entity: impl FnOnce(&mut Context<T>) -> T) -> Entity<T>;

    /// Reserve a slot for a entity to be inserted later.
    /// The returned [Reservation] allows you to obtain the [EntityId] for the future entity.
    fn reserve_entity<T: 'static>(&mut self) -> Reservation<T>;

    /// Insert a new entity in the app context based on a [Reservation] previously obtained from [`reserve_entity`].
    ///
    /// [`reserve_entity`]: Self::reserve_entity
    fn insert_entity<T: 'static>(
        &mut self,
        reservation: Reservation<T>,
        build_entity: impl FnOnce(&mut Context<T>) -> T,
    ) -> Entity<T>;

    /// Update a entity in the app context.
    #[track_caller]
    fn update_entity<T, R>(
        &mut self,
        handle: &Entity<T>,
        update: impl FnOnce(&mut T, &mut Context<T>) -> R,
    ) -> R
    where
        T: 'static;

    /// Update a entity in the app context.
    fn as_mut<'a, T>(&'a mut self, handle: &Entity<T>) -> GpuiBorrow<'a, T>
    where
        T: 'static;

    /// Read a entity from the app context.
    fn read_entity<T, R>(&self, handle: &Entity<T>, read: impl FnOnce(&T, &App) -> R) -> R
    where
        T: 'static;

    /// Update a window for the given handle.
    #[track_caller]
    fn update_window<T, F>(&mut self, window: AnyWindowHandle, f: F) -> Result<T>
    where
        F: FnOnce(AnyView, &mut Window, &mut App) -> T;

    /// Run `f` against the entity's *current* window — the most recently
    /// rendered window that referenced the entity. Returns `None` if the
    /// entity has no current window or that window is unavailable. See
    /// [`App::with_window`] for the underlying lookup.
    fn with_window<R>(
        &mut self,
        entity_id: EntityId,
        f: impl FnOnce(&mut Window, &mut App) -> R,
    ) -> Option<R>;

    /// Read a window off of the application context.
    fn read_window<T, R>(
        &self,
        window: &WindowHandle<T>,
        read: impl FnOnce(Entity<T>, &App) -> R,
    ) -> Result<R>
    where
        T: 'static;

    /// Spawn a future on a background thread
    fn background_spawn<R>(&self, future: impl Future<Output = R> + Send + 'static) -> Task<R>
    where
        R: Send + 'static;

    /// Read a global from this app context
    fn read_global<G, R>(&self, callback: impl FnOnce(&G, &App) -> R) -> R
    where
        G: Global;
}

/// Returned by [Context::reserve_entity] to later be passed to [Context::insert_entity].
/// Allows you to obtain the [EntityId] for a entity before it is created.
pub struct Reservation<T>(pub(crate) Slot<T>);

impl<T: 'static> Reservation<T> {
    /// Returns the [EntityId] that will be associated with the entity once it is inserted.
    pub fn entity_id(&self) -> EntityId {
        self.0.entity_id()
    }
}

/// This trait is used for the different visual contexts in GPUI that
/// require a window to be present.
pub trait VisualContext: AppContext {
    /// The result type for window operations.
    type Result<T>;

    /// Returns the handle of the window associated with this context.
    fn window_handle(&self) -> AnyWindowHandle;

    /// Update a view with the given callback
    fn update_window_entity<T: 'static, R>(
        &mut self,
        entity: &Entity<T>,
        update: impl FnOnce(&mut T, &mut Window, &mut Context<T>) -> R,
    ) -> Self::Result<R>;

    /// Create a new entity, with access to `Window`.
    fn new_window_entity<T: 'static>(
        &mut self,
        build_entity: impl FnOnce(&mut Window, &mut Context<T>) -> T,
    ) -> Self::Result<Entity<T>>;

    /// Replace the root view of a window with a new view.
    fn replace_root_view<V>(
        &mut self,
        build_view: impl FnOnce(&mut Window, &mut Context<V>) -> V,
    ) -> Self::Result<Entity<V>>
    where
        V: 'static + Render;

    /// Focus a entity in the window, if it implements the [`Focusable`] trait.
    fn focus<V>(&mut self, entity: &Entity<V>) -> Self::Result<()>
    where
        V: Focusable;
}

/// A trait for tying together the types of a GPUI entity and the events it can
/// emit.
pub trait EventEmitter<E: Any>: 'static {}

/// A helper trait for auto-implementing certain methods on contexts that
/// can be used interchangeably.
pub trait BorrowAppContext {
    /// Set a global value on the context.
    fn set_global<T: Global>(&mut self, global: T);
    /// Updates the global state of the given type.
    fn update_global<G, R>(&mut self, f: impl FnOnce(&mut G, &mut Self) -> R) -> R
    where
        G: Global;
    /// Updates the global state of the given type, creating a default if it didn't exist before.
    fn update_default_global<G, R>(&mut self, f: impl FnOnce(&mut G, &mut Self) -> R) -> R
    where
        G: Global + Default;
}

impl<C> BorrowAppContext for C
where
    C: std::borrow::BorrowMut<App>,
{
    fn set_global<G: Global>(&mut self, global: G) {
        self.borrow_mut().set_global(global)
    }

    #[track_caller]
    fn update_global<G, R>(&mut self, f: impl FnOnce(&mut G, &mut Self) -> R) -> R
    where
        G: Global,
    {
        let mut global = self.borrow_mut().lease_global::<G>();
        let result = f(&mut global, self);
        self.borrow_mut().end_global_lease(global);
        result
    }

    fn update_default_global<G, R>(&mut self, f: impl FnOnce(&mut G, &mut Self) -> R) -> R
    where
        G: Global + Default,
    {
        self.borrow_mut().default_global::<G>();
        self.update_global(f)
    }
}

/// Information about the GPU GPUI is running on.
#[derive(Default, Debug, serde::Serialize, serde::Deserialize, Clone)]
pub struct GpuSpecs {
    /// Whether the GPU is really a fake (like `llvmpipe`) running on the CPU.
    pub is_software_emulated: bool,
    /// The name of the device, as reported by Vulkan.
    pub device_name: String,
    /// The name of the driver, as reported by Vulkan.
    pub driver_name: String,
    /// Further information about the driver, as reported by Vulkan.
    pub driver_info: String,
}
