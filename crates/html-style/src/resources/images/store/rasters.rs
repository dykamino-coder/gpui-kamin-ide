//! Document SVG cache: requests, fonts and revisions of every loaded resource.

use super::ImageStore;
use crate::cache::{BoundedCache, MIB};
use crate::resources::images::{
    pixels::optional_bytes,
    svg_raster::{self, RasterRequest},
    types::CpuRaster,
};
use crate::resources::loader::{ResourceUrl, Revision, fetch};
use resvg::usvg::{FontdbResolver, fontdb::Database};
use std::sync::{Arc, Mutex};
mod identity;
use identity::Identity;
#[cfg(test)]
mod parser_tests;
#[cfg(test)]
mod review_tests;
#[cfg(test)]
mod static_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod use_tests;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ExternalResource {
    href: String,
    revision: Revision,
    bytes: Option<Arc<Vec<u8>>>,
}
type SourceKey = (Identity, RasterRequest);
type RasterKey = (Identity, RasterRequest, Vec<ExternalResource>);
type BytesKey = (ResourceUrl, Revision);

/// The document's fonts and the one resolver every raster of it shares.
struct Fonts {
    db: Arc<Database>,
    resolver: FontdbResolver,
}
impl Fonts {
    fn new(db: Arc<Database>) -> Arc<Self> {
        let of = db.clone();
        Arc::new(Self {
            db,
            resolver: FontdbResolver::new(move || of),
        })
    }
}

pub(super) struct Rasters {
    fonts: Arc<Fonts>,
    identities: BoundedCache<String, Identity>,
    cache: BoundedCache<RasterKey, Option<Arc<CpuRaster>>>,
    external: BoundedCache<BytesKey, Option<Arc<Vec<u8>>>>,
    dependencies: BoundedCache<SourceKey, Vec<String>>,
}
impl Default for Rasters {
    fn default() -> Self {
        // The markup API starts with no fonts; the document owner opts in.
        Self {
            fonts: Fonts::new(Arc::default()),
            identities: BoundedCache::new(4 * MIB, |id: &Identity| id.markup.len())
                .with_key_weight(String::len),
            cache: BoundedCache::new(128 * MIB, optional_bytes).with_key_weight(|k: &RasterKey| {
                k.0.markup.len()
                    + k.2
                        .iter()
                        .map(|d| d.href.len() + d.bytes.as_ref().map_or(0, |b| b.len()))
                        .sum::<usize>()
            }),
            external: BoundedCache::new(32 * MIB, |b: &Option<Arc<Vec<u8>>>| {
                b.as_ref().map_or(0, |b| b.len())
            })
            .with_key_weight(|k: &BytesKey| k.0.as_str().len()),
            dependencies: BoundedCache::new(4 * MIB, |urls: &Vec<String>| {
                urls.iter().map(|url| url.len() + size_of::<String>()).sum()
            })
            .with_key_weight(|k: &SourceKey| k.0.markup.len()),
        }
    }
}
impl Rasters {
    /// The same fonts, no rasters: a new document generation (another base) starts over.
    pub(super) fn emptied(&self) -> Self {
        Self {
            fonts: self.fonts.clone(),
            ..Self::default()
        }
    }
}
impl ImageStore {
    /// The store of the next revision of the same document
    /// (`DocumentValues::continuing`): its own requests, jobs, budget and
    /// cancellation, the same base and policy, and the SVG rasters of this one.
    /// A raster is keyed by its content (markup, request, fonts and every
    /// resource it read, by revision), so it stays valid in the next revision;
    /// a fresh store per revision dropped them all, and an edit that left an
    /// image alone rasterized it again.
    pub fn continuing(&self) -> Self {
        let mut next = Self::new(self.services.clone(), self.base.clone(), self.policy);
        next.rasters = self.rasters.clone();
        // Layout records can cross a rebuild. Reusing a slot and loading the
        // same number of URLs must not make different pixels look unchanged.
        next.revision = self.revision + u64::from(!self.by_request.is_empty());
        next.attempts = self.attempts;
        next
    }

    fn svg_resource(&self, href: &str, request: RasterRequest) -> ExternalResource {
        // The markup API does not inherit the document base. with_base resolves
        // the root SVG; usvg preserves bases of nested SVG resources.
        let (url, _) = ResourceUrl::resolve(href, None);
        let allowed =
            self.policy.allows(&url) && (request.external_resources || url.scheme() == "data");
        let revision = if allowed {
            self.services.loader.revision(&url)
        } else {
            Revision::Absent
        };
        let bytes = allowed
            .then(|| {
                self.rasters
                    .external
                    .get_or_insert_with((url.clone(), revision.clone()), || {
                        let loader = &*self.services.loader;
                        fetch(loader, &url, &self.budget, &self.cancel)
                            .ok()
                            .map(|loaded| Arc::new(loaded.bytes.to_vec()))
                    })
            })
            .flatten();
        ExternalResource {
            href: href.to_string(),
            revision,
            bytes,
        }
    }
    pub fn set_svg_fonts(&mut self, fonts: Arc<Database>) {
        if !Arc::ptr_eq(&self.rasters.fonts.db, &fonts) {
            self.rasters = Arc::new(Rasters {
                fonts: Fonts::new(fonts),
                ..Rasters::default()
            });
            self.changed();
        }
    }
    pub fn rasterize_svg(&self, markup: &str, request: RasterRequest) -> Option<Arc<CpuRaster>> {
        let identity = self.rasters.identities.get(markup).unwrap_or_else(|| {
            let identity = Identity::new(markup);
            self.rasters
                .identities
                .insert(markup.to_owned(), identity.clone());
            identity
        });
        let source = (identity, request);
        if let Some(hrefs) = self.rasters.dependencies.get(&source) {
            let resources = hrefs
                .iter()
                .map(|href| self.svg_resource(href, request))
                .collect();
            if let Some(hit) = self
                .rasters
                .cache
                .get(&(source.0.clone(), request, resources))
            {
                crate::work::add!(SvgRasterCacheHits, 1);
                return hit;
            }
        }
        crate::work::add!(SvgRasterCacheMisses, 1);
        // Only the parser knows which nested resources were requested. Retain
        // failures too: a newly available file must invalidate the fallback.
        let resources = Mutex::new(Vec::<ExternalResource>::new());
        let load = |href: &str| {
            let mut resources = resources.lock().ok()?;
            if let Some(resource) = resources.iter().find(|r| r.href == href) {
                return resource.bytes.clone();
            }
            let resource = self.svg_resource(href, request);
            let bytes = resource.bytes.clone();
            resources.push(resource);
            bytes
        };
        let raster = svg_raster::rasterize(
            &source.0.markup,
            request,
            &self.rasters.fonts.resolver,
            &load,
            self.policy.data,
        );
        let resources = resources.into_inner().ok()?;
        self.rasters.dependencies.insert(
            source.clone(),
            resources.iter().map(|r| r.href.clone()).collect(),
        );
        self.rasters
            .cache
            .insert((source.0, request, resources), raster.clone());
        raster
    }
}
