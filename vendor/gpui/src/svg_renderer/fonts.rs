//! KaminIDE patch: GPUI's SVG font choice behind usvg 0.51's `FontResolver`.

use super::{
    EMOJI_FONT_FAMILIES, fix_generic_font_families, is_emoji_presentation, load_bundled_fonts,
    select_emoji_font,
};
use crate::AssetSource;
use std::sync::{Arc, LazyLock};
use usvg::fontdb::{Database, Family, ID, Query};
use usvg::{FontData, FontKey, FontResolver, FontdbResolver};

type Load = Box<dyn FnOnce() -> Arc<Database> + Send>;

/// System and bundled fonts, read when the first text of an SVG needs them.
pub(super) struct SvgFonts {
    db: Arc<LazyLock<Arc<Database>, Load>>,
    installed: FontdbResolver,
}

impl SvgFonts {
    pub(super) fn new(
        assets: Arc<dyn AssetSource>,
        system: &'static LazyLock<Arc<Database>>,
    ) -> Self {
        let load: Load = Box::new(move || {
            let mut db = (***system).clone();
            load_bundled_fonts(&*assets, &mut db);
            fix_generic_font_families(&mut db);
            Arc::new(db)
        });
        let db = Arc::new(LazyLock::new(load));
        let shared = db.clone();
        Self {
            db,
            installed: FontdbResolver::new(move || (**shared).clone()),
        }
    }

    /// `FontdbResolver` numbers the faces in database order.
    fn key(&self, id: ID) -> Option<FontKey> {
        let place = self.db.faces().position(|face| face.id == id)?;
        Some(FontKey(place as u64))
    }

    fn id(&self, key: FontKey) -> Option<ID> {
        let place = usize::try_from(key.0).ok()?;
        self.db.faces().nth(place).map(|face| face.id)
    }
}

impl FontResolver for SvgFonts {
    fn select_font(&self, font: &usvg::Font) -> Option<FontKey> {
        self.installed.select_font(font).or_else(|| {
            // fontdb doesn't recognize CSS system font keywords like "system-ui"
            // or "ui-sans-serif", so fall back to sans-serif before any face.
            let sans = Query {
                families: &[Family::SansSerif],
                ..Default::default()
            };
            let any = || self.db.faces().next().map(|face| face.id);
            self.key(self.db.query(&sans).or_else(any)?)
        })
    }

    fn select_fallback(&self, c: char, font: &usvg::Font, used: &[FontKey]) -> Option<FontKey> {
        if is_emoji_presentation(c) {
            let tried: Vec<ID> = used.iter().filter_map(|key| self.id(*key)).collect();
            if let Some(id) = select_emoji_font(c, &tried, &self.db, EMOJI_FONT_FAMILIES) {
                return self.key(id);
            }
        }
        self.installed.select_fallback(c, font, used)
    }

    fn load(&self, key: FontKey) -> Option<FontData> {
        self.installed.load(key)
    }
}
