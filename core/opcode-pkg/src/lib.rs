//! Packages (spec section 8, ADR-012): MSYS2 (primary) and vcpkg (secondary)
//! for C/C++ with CMake wiring shown as a diff, the curated "essentials"
//! catalog, and the assembly package registry with GitHub search.

pub mod asm;
pub mod cmake_edit;
pub mod msys2;
pub mod vcpkg;

use serde::{Deserialize, Serialize};

use cmake_edit::CmakeUse;

/// A curated package (`contributes.packages`): the "essentials" list and the
/// CMake usage for packages whose files do not tell (header-only ASIO).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogEntry {
    pub id: String,
    pub title: String,
    pub description: String,
    /// MSYS2 package pattern (`{prefix}-boost`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub msys2: Option<String>,
    /// vcpkg port.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vcpkg: Option<String>,
    /// Overrides what the package's files suggest.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cmake: Option<CmakeUse>,
    #[serde(default)]
    pub license: String,
    /// Large download/build (protobuf, gRPC): marked in the UI.
    #[serde(default)]
    pub heavy: bool,
    /// Suggested for these project kinds (`gui`, `console`, `network`, `tests`, ...).
    #[serde(default)]
    pub tags: Vec<String>,
}

impl CatalogEntry {
    /// The MSYS2 package for an environment prefix.
    pub fn msys2_package(&self, prefix: &str) -> Option<String> {
        self.msys2.as_ref().map(|p| p.replace("{prefix}", prefix))
    }
}
