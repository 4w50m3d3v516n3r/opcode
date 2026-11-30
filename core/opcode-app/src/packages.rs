//! Package service IPC (spec section 8, ADR-012): one search over the
//! essentials catalog, MSYS2 (primary) and vcpkg (secondary); plans that
//! install a package into CMakeLists.txt, shown as a diff before anything is
//! written; dependencies recorded in opcode.project.json; the assembly
//! package registry with GitHub search; per-target include paths and libraries.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex};

use opcode_build::cmake::{self, Vcpkg};
use opcode_build::project::{self, AsmPackageRef, Dependency};
use opcode_pkg::asm::{self, Entry};
use opcode_pkg::cmake_edit::{self, CmakeUse};
use opcode_pkg::{CatalogEntry, msys2, vcpkg};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, State};

use crate::state::AppState;
use crate::toolchains::{Toolchains, active_arch};

pub const EVT_PROGRESS: &str = "packages://progress";

#[derive(Default)]
pub struct Packages {
    /// vcpkg port index (root it was read from): ~2,500 small files, read once.
    vcpkg_index: Mutex<Option<(PathBuf, Arc<Vec<vcpkg::Port>>)>>,
}

// ---------- locations ----------

fn setting(state: &AppState, key: &str) -> Option<Value> {
    state.settings.lock().unwrap().get(key)
}

fn local_opcode_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("Opcode")
}

/// The per-user store of assembly packages. With an isolated profile
/// (`OPCODE_HOME`) it lives in that profile.
pub fn asm_store(state: &AppState) -> PathBuf {
    if std::env::var_os("OPCODE_HOME").is_some() {
        state.paths.home.join("asm-packages")
    } else {
        local_opcode_dir().join("asm-packages")
    }
}

pub fn vcpkg_root(state: &AppState) -> PathBuf {
    setting(state, "packages.vcpkgRoot")
        .and_then(|v| v.as_str().map(str::to_string))
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| local_opcode_dir().join("vcpkg"))
}

fn vcpkg_installed(root: &Path) -> bool {
    root.join("vcpkg.exe").is_file() && root.join("scripts/buildsystems/vcpkg.cmake").is_file()
}

/// vcpkg for builds of `arch`, when installed.
pub fn vcpkg_for(state: &AppState, arch: &str) -> Option<Vcpkg> {
    let root = vcpkg_root(state);
    if !vcpkg_installed(&root) {
        return None;
    }
    let linkage = setting(state, "packages.vcpkgLinkage")
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "dynamic".into());
    Some(Vcpkg {
        root,
        triplet: vcpkg::triplet(arch, &linkage),
    })
}

/// Opcode's bundled registry (next to the bundled plugins).
fn bundled_registry(state: &AppState) -> PathBuf {
    if let Some(p) = std::env::var_os("OPCODE_REGISTRY") {
        return PathBuf::from(p);
    }
    state
        .bundled_plugins
        .parent()
        .map(|p| p.join("registry"))
        .unwrap_or_else(|| PathBuf::from("registry"))
}

pub fn catalog(state: &AppState) -> Vec<CatalogEntry> {
    let set = state.plugins.read().unwrap();
    let mut out = Vec::new();
    for p in &set.plugins {
        if let Some(v) = p.manifest.contributes.other.get("packages")
            && let Ok(list) = serde_json::from_value::<Vec<CatalogEntry>>(v.clone())
        {
            out.extend(list);
        }
    }
    out
}

fn msys2_prefix(tc: &Toolchains, arch: &str) -> Option<(PathBuf, String)> {
    let cfg = tc.config_for(arch)?;
    let pacman = cfg.environment.pacman()?;
    let prefix = cfg.environment.subsystem()?.package_prefix().to_string();
    Some((pacman, prefix))
}

async fn capture(program: &Path, args: &[String]) -> Result<String, String> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let out = cmd
        .output()
        .await
        .map_err(|e| format!("{}: {e}", program.display()))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("{} failed", program.display())
        } else {
            err
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

impl Packages {
    fn index(&self, root: &Path) -> Arc<Vec<vcpkg::Port>> {
        let mut g = self.vcpkg_index.lock().unwrap();
        if let Some((r, idx)) = g.as_ref()
            && r == root
        {
            return idx.clone();
        }
        let idx = Arc::new(vcpkg::load_index(root));
        *g = Some((root.to_path_buf(), idx.clone()));
        idx
    }
}

// ---------- search & info ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Row {
    pub source: String,
    pub package: String,
    pub name: String,
    pub description: String,
    pub version: String,
    pub installed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalog_id: Option<String>,
    pub heavy: bool,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub license: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchArgs {
    #[serde(default)]
    query: String,
    /// `all`, `msys2`, `vcpkg`.
    #[serde(default)]
    source: Option<String>,
}

#[tauri::command]
pub async fn packages_search(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    pk: State<'_, Packages>,
    args: SearchArgs,
) -> Result<Value, String> {
    let arch = active_arch(&state);
    let q = args.query.trim().to_string();
    let want = |s: &str| args.source.as_deref().is_none_or(|x| x == "all" || x == s);
    let cat = catalog(&state);
    let mut rows: Vec<Row> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    let msys = msys2_prefix(&tc, &arch);
    if want("msys2") {
        match &msys {
            Some((pacman, prefix)) if !q.is_empty() => {
                let terms: Vec<String> = q.split_whitespace().map(str::to_string).collect();
                match capture(pacman, &[vec!["-Ss".to_string()], terms].concat()).await {
                    Ok(text) => rows.extend(msys2::parse_search(&text, prefix).into_iter().map(|h| Row {
                        catalog_id: cat
                            .iter()
                            .find(|c| c.msys2_package(prefix).as_deref() == Some(h.package.as_str()))
                            .map(|c| c.id.clone()),
                        source: "msys2".into(),
                        package: h.package,
                        name: h.name,
                        description: h.description,
                        version: h.version,
                        installed: h.installed,
                        heavy: false,
                        license: String::new(),
                    })),
                    // pacman -Ss exits 1 when nothing matches.
                    Err(e) if e.contains("failed") || e.is_empty() => {}
                    Err(e) => warnings.push(format!("MSYS2: {e}")),
                }
            }
            Some(_) => {}
            None => warnings.push(format!(
                "No MSYS2 environment for {arch}: MSYS2 packages are unavailable (set one up in Toolchains)."
            )),
        }
    }
    let vroot = vcpkg_root(&state);
    let has_vcpkg = vcpkg_installed(&vroot);
    if want("vcpkg") && has_vcpkg && !q.is_empty() {
        let idx = pk.index(&vroot);
        rows.extend(vcpkg::search(&idx, &q, 40).into_iter().map(|p| {
            Row {
                catalog_id: cat
                    .iter()
                    .find(|c| c.vcpkg.as_deref() == Some(p.name.as_str()))
                    .map(|c| c.id.clone()),
                source: "vcpkg".into(),
                package: p.name.clone(),
                name: p.name.clone(),
                description: p.description.clone(),
                version: p.version.clone(),
                installed: false,
                heavy: false,
                license: p.license.clone(),
            }
        }));
    }
    // Curated entries first, then by relevance (exact name first).
    let lq = q.to_ascii_lowercase();
    for r in &mut rows {
        if let Some(c) = r
            .catalog_id
            .as_ref()
            .and_then(|id| cat.iter().find(|c| &c.id == id))
        {
            r.heavy = c.heavy;
            if r.license.is_empty() {
                r.license = c.license.clone();
            }
        }
    }
    rows.sort_by_key(|r| {
        (
            r.name.to_ascii_lowercase() != lq,
            r.catalog_id.is_none(),
            !r.name.to_ascii_lowercase().starts_with(&lq),
            r.source != "msys2",
            r.name.len(),
        )
    });
    Ok(json!({
        "rows": rows,
        "warnings": warnings,
        "vcpkg": { "installed": has_vcpkg, "root": vroot },
        "msys2": msys.is_some(),
        "arch": arch,
    }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InfoArgs {
    source: String,
    package: String,
}

#[tauri::command]
pub async fn packages_info(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    pk: State<'_, Packages>,
    args: InfoArgs,
) -> Result<Value, String> {
    match args.source.as_str() {
        "msys2" => {
            let arch = active_arch(&state);
            let (pacman, _) = msys2_prefix(&tc, &arch).ok_or("No MSYS2 environment.")?;
            let text = capture(&pacman, &["-Si".into(), args.package.clone()]).await?;
            let i = msys2::parse_info(&text);
            let installed = capture(&pacman, &["-Q".into(), args.package.clone()])
                .await
                .is_ok();
            Ok(json!({
                "source": "msys2", "package": i.package, "version": i.version, "description": i.description,
                "license": i.licenses, "homepage": i.url, "dependencies": i.depends,
                "installSize": i.installed_size, "downloadSize": i.download_size, "installed": installed,
            }))
        }
        "vcpkg" => {
            let idx = pk.index(&vcpkg_root(&state));
            let p = idx
                .iter()
                .find(|p| p.name == args.package)
                .ok_or_else(|| format!("no vcpkg port {}", args.package))?;
            Ok(json!({
                "source": "vcpkg", "package": p.name, "version": p.version, "description": p.description,
                "license": p.license, "homepage": p.homepage, "dependencies": p.dependencies,
                "installSize": "built from source on the next configure", "supports": p.supports, "installed": false,
            }))
        }
        s => Err(format!("unknown package source {s}")),
    }
}

#[tauri::command]
pub fn packages_catalog(state: State<'_, AppState>, tc: State<'_, Toolchains>) -> Value {
    let arch = active_arch(&state);
    let prefix = msys2_prefix(&tc, &arch).map(|(_, p)| p);
    let has_vcpkg = vcpkg_installed(&vcpkg_root(&state));
    let entries: Vec<Value> = catalog(&state)
        .into_iter()
        .map(|c| {
            let msys = prefix.as_deref().and_then(|p| c.msys2_package(p));
            let mut v = serde_json::to_value(&c).unwrap_or(Value::Null);
            v["msys2Package"] = json!(msys);
            v["source"] = json!(if msys.is_some() {
                "msys2"
            } else if c.vcpkg.is_some() {
                "vcpkg"
            } else {
                ""
            });
            v
        })
        .collect();
    json!({ "entries": entries, "vcpkg": has_vcpkg, "arch": arch })
}

// ---------- plans ----------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    /// Relative to the project root.
    pub path: String,
    /// None: the file is created.
    pub old_text: Option<String>,
    pub new_text: String,
    pub diff: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub root: String,
    pub target: String,
    pub files: Vec<FileChange>,
    #[serde(default)]
    pub dependencies: Vec<Dependency>,
    #[serde(default)]
    pub asm_packages: Vec<AsmPackageRef>,
    #[serde(default)]
    pub notes: Vec<String>,
    /// Other imported targets a package offers: `(package, targets)`.
    #[serde(default)]
    pub alternatives: Vec<(String, Vec<String>)>,
    /// MSYS2 packages to install before applying.
    #[serde(default)]
    pub install: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    /// `msys2`, `vcpkg`, `asm`, `catalog` (source chosen here), `manual`.
    source: String,
    #[serde(default)]
    package: String,
    #[serde(default)]
    catalog_id: Option<String>,
    #[serde(default)]
    version: Option<String>,
    /// manual: `include` or `library`.
    #[serde(default)]
    kind: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanArgs {
    root: String,
    #[serde(default)]
    target: Option<String>,
    items: Vec<PlanItem>,
}

fn read_opt(p: &Path) -> Option<String> {
    std::fs::read_to_string(p).ok()
}

/// The vcpkg install tree of any configured build folder.
fn vcpkg_installed_tree(root: &Path, triplet: &str) -> Option<PathBuf> {
    std::fs::read_dir(root.join("build"))
        .ok()?
        .flatten()
        .map(|e| e.path().join("vcpkg_installed").join(triplet))
        .find(|p| p.is_dir())
}

async fn msys2_use(pacman: &Path, msys_root: &Path, package: &str) -> Result<CmakeUse, String> {
    let list = capture(pacman, &["-Ql".into(), package.into()])
        .await
        .map_err(|_| format!("{package} is not installed yet."))?;
    let files = msys2::parse_file_list(&list, msys_root);
    Ok(msys2::cmake_use(&files, read_opt))
}

#[tauri::command]
pub async fn packages_plan(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    args: PlanArgs,
) -> Result<Plan, String> {
    let root = PathBuf::from(&args.root);
    let cml_path = root.join("CMakeLists.txt");
    let original = std::fs::read_to_string(&cml_path)
        .map_err(|_| "This folder has no CMakeLists.txt.".to_string())?;
    let target = match args.target.filter(|t| !t.is_empty()) {
        Some(t) => t,
        None => cmake_edit::targets(&original)
            .into_iter()
            .next()
            .ok_or("CMakeLists.txt defines no target.")?,
    };
    let arch = active_arch(&state);
    let cfg = tc.config_for(&arch);
    let msys = msys2_prefix(&tc, &arch);
    let msys_root = cfg
        .as_ref()
        .and_then(|c| c.environment.msys2_root().map(Path::to_path_buf));
    let cat = catalog(&state);
    let vroot = vcpkg_root(&state);
    let mut plan = Plan {
        root: args.root.clone(),
        target: target.clone(),
        ..Default::default()
    };
    let mut text = original.clone();
    let mut manifest: Option<(Option<String>, String)> = None;
    let mut helper = false;

    for item in &args.items {
        let entry = item
            .catalog_id
            .as_ref()
            .and_then(|id| cat.iter().find(|c| &c.id == id))
            .cloned();
        let mut source = item.source.clone();
        let mut package = item.package.clone();
        if source == "catalog" {
            let e = entry.as_ref().ok_or("unknown catalog entry")?;
            match (
                e.msys2_package(msys.as_ref().map(|m| m.1.as_str()).unwrap_or("")),
                &e.vcpkg,
            ) {
                (Some(p), _) if msys.is_some() => {
                    source = "msys2".into();
                    package = p;
                }
                (_, Some(v)) => {
                    source = "vcpkg".into();
                    package = v.clone();
                }
                _ => return Err(format!("{} has no package for this environment.", e.title)),
            }
        }
        let title = entry
            .as_ref()
            .map(|e| e.title.clone())
            .unwrap_or_else(|| package.clone());
        let (use_, dep_name) = match source.as_str() {
            "msys2" => {
                let (pacman, prefix) = msys
                    .clone()
                    .ok_or("No MSYS2 environment for this architecture.")?;
                let installed = capture(&pacman, &["-Q".into(), package.clone()])
                    .await
                    .is_ok();
                if !installed {
                    plan.install.push(package.clone());
                }
                let u = match entry.as_ref().and_then(|e| e.cmake.clone()) {
                    Some(u) => u,
                    None if installed => {
                        msys2_use(
                            &pacman,
                            msys_root.as_deref().unwrap_or(Path::new("")),
                            &package,
                        )
                        .await?
                    }
                    None => CmakeUse {
                        note: Some(format!(
                            "{package} is installed first; then plan again to see its CMake targets."
                        )),
                        ..Default::default()
                    },
                };
                plan.dependencies.push(Dependency {
                    name: entry.as_ref().map(|e| e.id.clone()).unwrap_or_else(|| {
                        package
                            .trim_start_matches(&format!("{prefix}-"))
                            .to_string()
                    }),
                    source: "msys2".into(),
                    package: package.replacen(&prefix, "{prefix}", 1),
                });
                (u, title)
            }
            "vcpkg" => {
                if !vcpkg_installed(&vroot) {
                    return Err(
                        "vcpkg is not installed. Install it from the Packages panel first.".into(),
                    );
                }
                let (old, cur) = match manifest.take() {
                    Some(m) => m,
                    None => {
                        let old = read_opt(&root.join("vcpkg.json"));
                        let cur = old.clone().unwrap_or_default();
                        (old, cur)
                    }
                };
                let (next, _) =
                    vcpkg::manifest_add((!cur.is_empty()).then_some(cur.as_str()), &package)?;
                manifest = Some((old, next));
                let triplet = vcpkg_for(&state, &arch)
                    .map(|v| v.triplet)
                    .unwrap_or_default();
                let u = match entry.as_ref().and_then(|e| e.cmake.clone()) {
                    Some(u) => u,
                    None => vcpkg::cmake_use(
                        &vroot,
                        &package,
                        vcpkg_installed_tree(&root, &triplet).as_deref(),
                    ),
                };
                plan.dependencies.push(Dependency {
                    name: entry
                        .as_ref()
                        .map(|e| e.id.clone())
                        .unwrap_or_else(|| package.clone()),
                    source: "vcpkg".into(),
                    package: package.clone(),
                });
                (u, title)
            }
            "asm" => {
                let store = asm_store(&state);
                let installed = asm::installed(&store);
                let e = installed
                    .iter()
                    .filter(|e| e.name == package)
                    .find(|e| item.version.as_ref().is_none_or(|v| &e.version == v))
                    .ok_or_else(|| format!("{package} is not installed in the package store."))?;
                helper = true;
                plan.asm_packages.push(AsmPackageRef {
                    name: e.name.clone(),
                    version: e.version.clone(),
                });
                if e.unvetted {
                    plan.notes.push(format!(
                        "{}: unvetted (from GitHub, license {}); nobody checked that it assembles with this toolchain.",
                        e.name, e.license
                    ));
                }
                (asm::cmake_use(e), e.name.clone())
            }
            "manual" => {
                let value = package.trim().trim_matches('"').replace('\\', "/");
                if value.is_empty() {
                    return Err("Enter a folder or library.".into());
                }
                let line = match item.kind.as_deref() {
                    Some("include") => {
                        format!("target_include_directories({{target}} PRIVATE \"{value}\")")
                    }
                    Some("library") => {
                        format!("target_link_libraries({{target}} PRIVATE \"{value}\")")
                    }
                    _ => return Err("kind must be include or library".into()),
                };
                (
                    CmakeUse {
                        target_lines: vec![line],
                        ..Default::default()
                    },
                    format!("Manual {}", item.kind.as_deref().unwrap_or("")),
                )
            }
            s => return Err(format!("unknown package source {s}")),
        };
        if !use_.alternatives.is_empty() {
            plan.alternatives
                .push((dep_name.clone(), use_.alternatives.clone()));
        }
        if let Some(n) = &use_.note {
            plan.notes.push(format!("{dep_name}: {n}"));
        }
        if !use_.is_empty() {
            text = cmake_edit::add(&text, &target, &dep_name, &use_)?.new_text;
        }
    }
    if text != original {
        plan.files.push(FileChange {
            path: "CMakeLists.txt".into(),
            diff: cmake_edit::unified_diff(&original, &text, "CMakeLists.txt"),
            old_text: Some(original),
            new_text: text,
        });
    }
    if let Some((old, new)) = manifest
        && old.as_deref() != Some(new.as_str())
    {
        plan.files.push(FileChange {
            path: "vcpkg.json".into(),
            diff: cmake_edit::unified_diff(old.as_deref().unwrap_or(""), &new, "vcpkg.json"),
            old_text: old,
            new_text: new,
        });
        plan.notes.push(
            "vcpkg builds its ports during the next configure (the first one takes a while)."
                .into(),
        );
    }
    if helper && !root.join(asm::CMAKE_HELPER_PATH).is_file() {
        plan.files.push(FileChange {
            path: asm::CMAKE_HELPER_PATH.into(),
            old_text: None,
            new_text: asm::CMAKE_HELPER.into(),
            diff: cmake_edit::unified_diff("", asm::CMAKE_HELPER, asm::CMAKE_HELPER_PATH),
        });
    }
    Ok(plan)
}

/// Write a plan: refuses when a file changed since it was planned.
#[tauri::command]
pub fn packages_apply(plan: Plan) -> Result<Value, String> {
    let root = PathBuf::from(&plan.root);
    for f in &plan.files {
        if f.path.contains("..") || Path::new(&f.path).is_absolute() {
            return Err(format!("refusing to write {}", f.path));
        }
        let now = read_opt(&root.join(&f.path));
        if now.as_deref().map(|t| t.replace("\r\n", "\n"))
            != f.old_text.as_deref().map(|t| t.replace("\r\n", "\n"))
        {
            return Err(format!(
                "{} changed since the preview. Review the changes again.",
                f.path
            ));
        }
    }
    for f in &plan.files {
        let p = root.join(&f.path);
        if let Some(d) = p.parent() {
            std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
        }
        std::fs::write(&p, &f.new_text).map_err(|e| format!("{}: {e}", p.display()))?;
    }
    if !plan.dependencies.is_empty() || !plan.asm_packages.is_empty() {
        project::update_project_file(&root, |pf| {
            for d in &plan.dependencies {
                if !pf
                    .dependencies
                    .iter()
                    .any(|x| x.source == d.source && x.package == d.package)
                {
                    pf.dependencies.push(d.clone());
                }
            }
            for a in &plan.asm_packages {
                pf.asm_packages.retain(|x| x.name != a.name);
                pf.asm_packages.push(a.clone());
            }
        })?;
    }
    Ok(json!({ "written": plan.files.iter().map(|f| f.path.clone()).collect::<Vec<_>>() }))
}

/// What `Restore` has to do for a project: MSYS2 packages to install (the UI
/// runs the installer), missing assembly packages (installed here). vcpkg
/// ports are restored by the next configure.
#[tauri::command]
pub async fn packages_restore(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    root: String,
) -> Result<Value, String> {
    let root = PathBuf::from(root);
    let pf = project::detect(&root).file;
    let arch = active_arch(&state);
    let mut missing = vec![];
    if let Some((pacman, prefix)) = msys2_prefix(&tc, &arch) {
        for d in pf.dependencies.iter().filter(|d| d.source == "msys2") {
            let name = d.package.replace("{prefix}", &prefix);
            if capture(&pacman, &["-Q".into(), name.clone()])
                .await
                .is_err()
            {
                missing.push(name);
            }
        }
    }
    let store = asm_store(&state);
    let have = asm::installed(&store);
    let index = registry_entries(&state).await;
    let mut asm_installed = vec![];
    let mut errors = vec![];
    for a in &pf.asm_packages {
        if have
            .iter()
            .any(|e| e.name == a.name && e.version == a.version)
        {
            continue;
        }
        match index
            .iter()
            .find(|e| e.name == a.name && e.version == a.version)
        {
            Some(e) => {
                match asm::install(e, &store, &std::env::temp_dir().join("opcode-asm-work")).await {
                    Ok(_) => asm_installed.push(a.name.clone()),
                    Err(err) => errors.push(format!("{}: {err}", a.name)),
                }
            }
            None => errors.push(format!(
                "{} {} is in no registry (install it again from GitHub).",
                a.name, a.version
            )),
        }
    }
    let vcpkg_deps = pf
        .dependencies
        .iter()
        .filter(|d| d.source == "vcpkg")
        .count();
    Ok(
        json!({ "msys2Missing": missing, "asmInstalled": asm_installed, "errors": errors, "vcpkg": vcpkg_deps }),
    )
}

// ---------- assembly packages ----------

async fn registry_entries(state: &AppState) -> Vec<Entry> {
    let mut sources: Vec<String> = vec![
        bundled_registry(state)
            .join("index.json")
            .display()
            .to_string(),
    ];
    if let Some(Value::Array(more)) = setting(state, "packages.asmRegistries") {
        sources.extend(
            more.into_iter()
                .filter_map(|v| v.as_str().map(str::to_string)),
        );
    }
    let mut out: Vec<Entry> = vec![];
    for s in sources {
        let Ok(bytes) = asm::fetch(&s).await else {
            continue;
        };
        let base = if s.starts_with("https://") {
            s.clone()
        } else {
            Path::new(&s)
                .parent()
                .map(|p| p.display().to_string())
                .unwrap_or_default()
        };
        if let Ok(idx) = asm::parse_index(&String::from_utf8_lossy(&bytes), &base) {
            for e in idx.packages {
                if !out
                    .iter()
                    .any(|x| x.name == e.name && x.version == e.version)
                {
                    out.push(e);
                }
            }
        }
    }
    out
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsmSearchArgs {
    #[serde(default)]
    query: String,
    #[serde(default)]
    assembler: Option<String>,
}

#[tauri::command]
pub async fn packages_asm_search(
    state: State<'_, AppState>,
    args: AsmSearchArgs,
) -> Result<Value, String> {
    let entries = registry_entries(&state).await;
    let have = asm::installed(&asm_store(&state));
    let assembler = args.assembler.filter(|a| !a.is_empty());
    let mut rows: Vec<Value> = asm::search(&entries, &args.query, assembler.as_deref())
        .into_iter()
        .map(|e| {
            let mut v = serde_json::to_value(e).unwrap_or(Value::Null);
            v["installed"] = json!(
                have.iter()
                    .any(|h| h.name == e.name && h.version == e.version)
            );
            v
        })
        .collect();
    // Installed unvetted packages (GitHub) are listed too.
    for h in have.iter().filter(|h| h.unvetted) {
        if asm::search(std::slice::from_ref(h), &args.query, None).is_empty() {
            continue;
        }
        let mut v = serde_json::to_value(h).unwrap_or(Value::Null);
        v["installed"] = json!(true);
        rows.push(v);
    }
    Ok(json!({ "rows": rows, "store": asm_store(&state) }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsmInstallArgs {
    name: String,
    #[serde(default)]
    version: Option<String>,
}

#[tauri::command]
pub async fn packages_asm_install(
    state: State<'_, AppState>,
    args: AsmInstallArgs,
) -> Result<Entry, String> {
    let entries = registry_entries(&state).await;
    let e = entries
        .iter()
        .filter(|e| e.name == args.name)
        .find(|e| args.version.as_ref().is_none_or(|v| &e.version == v))
        .ok_or_else(|| format!("{} is not in the registry.", args.name))?;
    asm::install(
        e,
        &asm_store(&state),
        &std::env::temp_dir().join("opcode-asm-work"),
    )
    .await?;
    Ok(e.clone())
}

#[tauri::command]
pub async fn packages_github_search(query: String) -> Result<Vec<asm::GithubRepo>, String> {
    if query.trim().is_empty() {
        return Ok(vec![]);
    }
    asm::github_search(query.trim()).await
}

/// Install a GitHub repository (unvetted) at its current commit.
#[tauri::command]
pub async fn packages_github_install(
    state: State<'_, AppState>,
    full_name: String,
) -> Result<Entry, String> {
    let mut e = asm::github_entry(&full_name).await?;
    let store = asm_store(&state);
    let dest = asm::install(&e, &store, &std::env::temp_dir().join("opcode-asm-work")).await?;
    e.include = asm::guess_includes(&dest);
    let marker = serde_json::to_string_pretty(&e).map_err(|x| x.to_string())?;
    std::fs::write(dest.join("opcode-package.json"), marker).map_err(|x| x.to_string())?;
    Ok(e)
}

// ---------- vcpkg setup ----------

/// Clone and bootstrap vcpkg into its folder (asked for by the user).
#[tauri::command]
pub async fn packages_vcpkg_setup(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Value, String> {
    let root = vcpkg_root(&state);
    if vcpkg_installed(&root) {
        return Ok(json!({ "root": root, "already": true }));
    }
    let progress = |line: &str| {
        let _ = app.emit(EVT_PROGRESS, json!({ "line": line }));
    };
    if !root.join(".git").is_dir() {
        let git = which("git")
            .ok_or("vcpkg needs Git (https://git-scm.com). Install it, then try again.")?;
        progress("Cloning vcpkg (github.com/microsoft/vcpkg)...");
        std::fs::create_dir_all(root.parent().unwrap_or(Path::new(".")))
            .map_err(|e| e.to_string())?;
        capture(
            &git,
            &[
                "clone".into(),
                "--depth".into(),
                "1".into(),
                "https://github.com/microsoft/vcpkg".into(),
                root.display().to_string(),
            ],
        )
        .await?;
    }
    progress("Bootstrapping vcpkg (downloads vcpkg.exe)...");
    let bat = root.join("bootstrap-vcpkg.bat");
    let mut cmd = tokio::process::Command::new("cmd.exe");
    cmd.args(["/d", "/c"])
        .arg(&bat)
        .arg("-disableMetrics")
        .current_dir(&root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let out = cmd.output().await.map_err(|e| e.to_string())?;
    if !out.status.success() || !vcpkg_installed(&root) {
        return Err(format!(
            "bootstrap-vcpkg failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    progress("vcpkg is ready.");
    Ok(json!({ "root": root, "already": false }))
}

fn which(exe: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|d| d.join(format!("{exe}.exe")))
        .find(|p| p.is_file())
}

// ---------- include paths & libraries ----------

fn origin(path: &str, root: &Path, msys_root: Option<&Path>, store: &Path) -> &'static str {
    let p = path.replace('\\', "/").to_ascii_lowercase();
    let under = |d: &Path| {
        let d = d
            .display()
            .to_string()
            .replace('\\', "/")
            .to_ascii_lowercase();
        !d.is_empty() && p.starts_with(d.trim_end_matches('/'))
    };
    if p.contains("/vcpkg_installed/") {
        "vcpkg"
    } else if under(store) {
        "asm package"
    } else if under(root) {
        "CMake"
    } else if msys_root.is_some_and(under) {
        if p.contains("/lib/gcc/") {
            "toolchain"
        } else {
            "MSYS2"
        }
    } else if p.starts_with("-l") || !p.contains('/') {
        "toolchain"
    } else {
        "manual"
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageArgs {
    root: String,
    build_dir: String,
}

#[tauri::command]
pub fn packages_target_usage(
    state: State<'_, AppState>,
    tc: State<'_, Toolchains>,
    args: UsageArgs,
) -> Result<Value, String> {
    let root = PathBuf::from(&args.root);
    let dir = PathBuf::from(&args.build_dir);
    let targets = cmake::read_codemodel(&dir, &root)?;
    let arch = active_arch(&state);
    let msys_root = tc
        .config_for(&arch)
        .and_then(|c| c.environment.msys2_root().map(Path::to_path_buf));
    let store = asm_store(&state);
    let mut out = vec![];
    for t in targets.iter().filter(|t| t.kind != "UTILITY") {
        let Ok(u) = cmake::target_usage(&dir, &t.name) else {
            continue;
        };
        out.push(json!({
            "name": u.name,
            "kind": t.kind,
            "languages": u.languages,
            "includes": u.includes.iter().map(|(p, sys)| {
                let s = p.display().to_string();
                json!({ "path": s, "system": sys, "origin": origin(&s, &root, msys_root.as_deref(), &store) })
            }).collect::<Vec<_>>(),
            "defines": u.defines,
            "libraries": u.libraries.iter().flat_map(|l| {
                // `-lkernel32 -luser32 ...` arrives as one fragment.
                l.split_whitespace().map(str::to_string).collect::<Vec<_>>()
            }).map(|l| json!({ "item": l, "origin": origin(&l, &root, msys_root.as_deref(), &store) })).collect::<Vec<_>>(),
        }));
    }
    Ok(json!({ "targets": out }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins() {
        let root = Path::new(r"C:\p");
        let msys = Path::new(r"C:\msys64");
        let store = Path::new(r"C:\Users\u\AppData\Local\Opcode\asm-packages");
        let o = |s: &str| origin(s, root, Some(msys), store);
        assert_eq!(o(r"C:\p\include"), "CMake");
        assert_eq!(
            o("C:/p/build/x64-debug/vcpkg_installed/x64-mingw-dynamic/include"),
            "vcpkg"
        );
        assert_eq!(o("C:/msys64/ucrt64/include"), "MSYS2");
        assert_eq!(o("C:/msys64/ucrt64/lib/libfmt.dll.a"), "MSYS2");
        assert_eq!(o("-lws2_32"), "toolchain");
        assert_eq!(
            o(r"C:\Users\u\AppData\Local\Opcode\asm-packages\nasmx\1\inc"),
            "asm package"
        );
        assert_eq!(o("D:/libs/foo.a"), "manual");
    }
}
