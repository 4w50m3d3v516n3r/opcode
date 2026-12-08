//! Plugin administration (spec sections 10–11, ADR-013): permission grants,
//! per-plugin storage, process and network access on behalf of plugins (the
//! UI's PluginHost checks permissions first), installing `.opx` packages
//! from a file, a URL or a git repository, and plugin development
//! workspaces in `plugins-dev` (scaffold, validate, keep, discard).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Instant;

use opcode_core::API_VERSION;
use opcode_core::opx::{self, SignatureStatus};
use opcode_core::plugins;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{AppHandle, State};

use crate::state::AppState;

const MAX_OUTPUT: usize = 4 * 1024 * 1024;

// ---------- grants ----------

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub version: String,
    pub permissions: Vec<String>,
}

fn grants_file(state: &AppState) -> PathBuf {
    state.paths.home.join("plugin-grants.json")
}

pub fn load_grants(state: &AppState) -> BTreeMap<String, Grant> {
    std::fs::read_to_string(grants_file(state))
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default()
}

fn save_grants(state: &AppState, g: &BTreeMap<String, Grant>) -> Result<(), String> {
    std::fs::create_dir_all(&state.paths.home).map_err(|e| e.to_string())?;
    std::fs::write(
        grants_file(state),
        serde_json::to_string_pretty(g).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn plugins_grants(state: State<'_, AppState>) -> BTreeMap<String, Grant> {
    load_grants(&state)
}

/// Record that the user approved `permissions` for this plugin version.
/// Grants hold for later versions with the same major version and the same
/// or fewer permissions (checked by the PluginHost).
#[tauri::command]
pub fn plugins_grant(
    state: State<'_, AppState>,
    id: String,
    version: String,
    permissions: Vec<String>,
) -> Result<(), String> {
    let mut g = load_grants(&state);
    g.insert(
        id,
        Grant {
            version,
            permissions,
        },
    );
    save_grants(&state, &g)
}

#[tauri::command]
pub fn plugins_revoke(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let mut g = load_grants(&state);
    g.remove(&id);
    save_grants(&state, &g)
}

// ---------- storage ----------

fn storage_file(state: &AppState, plugin: &str) -> Result<PathBuf, String> {
    if !plugin
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
    {
        return Err("bad plugin id".into());
    }
    Ok(state
        .paths
        .home
        .join("plugin-storage")
        .join(format!("{plugin}.json")))
}

#[tauri::command]
pub fn plugin_storage_get(state: State<'_, AppState>, plugin: String) -> Result<Value, String> {
    let f = storage_file(&state, &plugin)?;
    Ok(std::fs::read_to_string(f)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| json!({})))
}

#[tauri::command]
pub fn plugin_storage_set(
    state: State<'_, AppState>,
    plugin: String,
    key: String,
    value: Value,
) -> Result<(), String> {
    let f = storage_file(&state, &plugin)?;
    let mut all: serde_json::Map<String, Value> = std::fs::read_to_string(&f)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_default();
    if value.is_null() {
        all.remove(&key);
    } else {
        all.insert(key, value);
    }
    let text = serde_json::to_string(&all).map_err(|e| e.to_string())?;
    if text.len() > 8 * 1024 * 1024 {
        return Err("plugin storage is limited to 8 MB".into());
    }
    std::fs::create_dir_all(f.parent().expect("has parent")).map_err(|e| e.to_string())?;
    std::fs::write(&f, text).map_err(|e| e.to_string())
}

// ---------- processes & network (permission-checked by the PluginHost) ----------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessArgs {
    program: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    cwd: Option<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
    #[serde(default)]
    stdin: Option<String>,
}

fn clip(bytes: &[u8]) -> String {
    let s = String::from_utf8_lossy(&bytes[..bytes.len().min(MAX_OUTPUT)]).into_owned();
    if bytes.len() > MAX_OUTPUT {
        format!("{s}\n[output truncated]")
    } else {
        s
    }
}

#[tauri::command]
pub async fn plugin_process_run(args: ProcessArgs) -> Result<Value, String> {
    let t0 = Instant::now();
    let mut cmd = tokio::process::Command::new(&args.program);
    cmd.args(&args.args)
        .stdin(if args.stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(c) = &args.cwd {
        cmd.current_dir(c);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let mut child = cmd.spawn().map_err(|e| format!("{}: {e}", args.program))?;
    if let (Some(text), Some(mut s)) = (args.stdin, child.stdin.take()) {
        use tokio::io::AsyncWriteExt;
        let _ = s.write_all(text.as_bytes()).await;
    }
    let timeout =
        std::time::Duration::from_millis(args.timeout_ms.unwrap_or(120_000).min(30 * 60_000));
    let out = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| format!("{} timed out", args.program))?
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "code": out.status.code(),
        "stdout": clip(&out.stdout),
        "stderr": clip(&out.stderr),
        "durationMs": t0.elapsed().as_millis() as u64,
    }))
}

fn system32(exe: &str) -> PathBuf {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    Path::new(&root).join("System32").join(exe)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchArgs {
    url: String,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    headers: BTreeMap<String, String>,
    #[serde(default)]
    body: Option<String>,
}

/// HTTPS requests for plugins with the `network` permission (plugin workers
/// themselves cannot reach the network: the page CSP blocks it).
#[tauri::command]
pub async fn plugin_fetch(args: FetchArgs) -> Result<Value, String> {
    if !args.url.starts_with("https://") {
        return Err("plugins may only make https requests".into());
    }
    let mut cmd = tokio::process::Command::new(system32("curl.exe"));
    cmd.args([
        "-sS",
        "--proto",
        "=https",
        "--max-time",
        "60",
        "-A",
        "Opcode-plugin",
        "-w",
        "\n%{http_code}",
    ]);
    if let Some(m) = &args.method {
        cmd.args(["-X", m]);
    }
    for (k, v) in &args.headers {
        cmd.arg("-H").arg(format!("{k}: {v}"));
    }
    if args.body.is_some() {
        cmd.args(["--data-binary", "@-"]);
    }
    cmd.arg(&args.url)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    let mut child = cmd.spawn().map_err(|e| e.to_string())?;
    if let Some(mut s) = child.stdin.take() {
        use tokio::io::AsyncWriteExt;
        if let Some(b) = &args.body {
            let _ = s.write_all(b.as_bytes()).await;
        }
    }
    let out = child.wait_with_output().await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let text = clip(&out.stdout);
    let (body, status) = text.rsplit_once('\n').unwrap_or((&text, "0"));
    Ok(json!({ "status": status.trim().parse::<u16>().unwrap_or(0), "body": body }))
}

// ---------- install / uninstall ----------

fn trusted_keys(state: &AppState) -> Vec<String> {
    match state
        .settings
        .lock()
        .unwrap()
        .get("plugins.trustedPublishers")
    {
        Some(Value::Array(a)) => a
            .into_iter()
            .filter_map(|v| v.as_str().map(str::to_string))
            .collect(),
        _ => vec![],
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallArgs {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    git: Option<String>,
    /// Install even when the package is unsigned (the UI asked the user).
    #[serde(default)]
    allow_unsigned: bool,
}

fn copy_dir(from: &Path, to: &Path, skip: &dyn Fn(&str) -> bool) -> Result<(), String> {
    std::fs::create_dir_all(to).map_err(|e| e.to_string())?;
    for e in std::fs::read_dir(from)
        .map_err(|e| e.to_string())?
        .flatten()
    {
        let name = e.file_name().to_string_lossy().into_owned();
        if skip(&name) {
            continue;
        }
        let (src, dst) = (e.path(), to.join(&name));
        if src.is_dir() {
            copy_dir(&src, &dst, &|n| n == ".git" || n == "node_modules")?;
        } else {
            std::fs::copy(&src, &dst).map_err(|e| format!("{}: {e}", src.display()))?;
        }
    }
    Ok(())
}

fn work_dir(state: &AppState, what: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!(
        "opcode-{what}-{}-{}",
        std::process::id(),
        state.paths.home.display().to_string().len()
    ));
    let _ = std::fs::remove_dir_all(&d);
    d
}

/// Install a plugin from an `.opx` file, an https URL to one, or a git repository.
#[tauri::command]
pub async fn plugins_install(
    app: AppHandle,
    state: State<'_, AppState>,
    args: InstallArgs,
) -> Result<Value, String> {
    let work = work_dir(&state, "install");
    std::fs::create_dir_all(&work).map_err(|e| e.to_string())?;
    let staged = work.join("plugin");
    let result = async {
        if let Some(repo) = &args.git {
            if !(repo.starts_with("https://") || Path::new(repo).is_dir()) {
                return Err("git installs need an https URL or a local repository".to_string());
            }
            let out = tokio::process::Command::new("git")
                .args(["clone", "--depth", "1", repo])
                .arg(&staged)
                .stdin(Stdio::null())
                .output()
                .await
                .map_err(|e| format!("git: {e} (is Git installed?)"))?;
            if !out.status.success() {
                return Err(format!(
                    "git clone failed: {}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            let _ = std::fs::remove_dir_all(staged.join(".git"));
        } else {
            let file = match (&args.path, &args.url) {
                (Some(p), _) => PathBuf::from(p),
                (None, Some(u)) => {
                    if !u.starts_with("https://") {
                        return Err("plugin URLs must be https".to_string());
                    }
                    let f = work.join("download.opx");
                    let out = tokio::process::Command::new(system32("curl.exe"))
                        .args([
                            "-fsSL",
                            "--proto",
                            "=https",
                            "--max-time",
                            "120",
                            "-A",
                            "Opcode",
                            "-o",
                        ])
                        .arg(&f)
                        .arg(u)
                        .output()
                        .await
                        .map_err(|e| e.to_string())?;
                    if !out.status.success() {
                        return Err(format!(
                            "download failed: {}",
                            String::from_utf8_lossy(&out.stderr).trim()
                        ));
                    }
                    f
                }
                _ => return Err("nothing to install".to_string()),
            };
            opx::unpack(&file, &staged)?;
        }
        let signature = opx::verify(&staged, &trusted_keys(&state))?;
        if signature == SignatureStatus::Unsigned && !args.allow_unsigned {
            return Ok(json!({ "needsConfirmation": "unsigned" }));
        }
        let api = semver::Version::parse(API_VERSION).expect("semver");
        let (manifest, warnings) = plugins::load_manifest_with_warnings(&staged, &api)?;
        if state
            .plugins
            .read()
            .unwrap()
            .get(&manifest.id)
            .is_some_and(|p| p.bundled)
        {
            return Err(format!(
                "'{}' is a bundled plugin and cannot be replaced",
                manifest.id
            ));
        }
        let dest = state.paths.user_plugins.join(&manifest.id);
        if dest.exists() {
            trash::delete(&dest)
                .or_else(|_| std::fs::remove_dir_all(&dest))
                .map_err(|e| format!("removing the old version: {e}"))?;
        }
        copy_dir(&staged, &dest, &|_| false)?;
        Ok(json!({
            "id": manifest.id, "name": manifest.name, "version": manifest.version,
            "permissions": manifest.permissions, "signature": signature, "warnings": warnings,
        }))
    }
    .await;
    let _ = std::fs::remove_dir_all(&work);
    let v = result?;
    if v.get("needsConfirmation").is_none() {
        crate::ipc::rescan(&app, &state);
    }
    Ok(v)
}

#[tauri::command]
pub fn plugins_uninstall(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let p = state
        .plugins
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| format!("no plugin {id}"))?;
    if p.bundled {
        return Err("bundled plugins cannot be uninstalled (disable them instead)".into());
    }
    trash::delete(&p.dir)
        .or_else(|_| std::fs::remove_dir_all(&p.dir))
        .map_err(|e| e.to_string())?;
    // Its stored data and its permission grant go with it: a plugin installed
    // again later starts fresh and asks again.
    if let Ok(f) = storage_file(&state, &id)
        && f.exists()
    {
        let _ = trash::delete(&f).or_else(|_| std::fs::remove_file(&f));
    }
    let mut g = load_grants(&state);
    if g.remove(&id).is_some() {
        save_grants(&state, &g)?;
    }
    crate::ipc::rescan(&app, &state);
    Ok(())
}

/// Package an installed or development plugin as `.opx` (optionally signed).
#[tauri::command]
pub fn plugins_pack(
    state: State<'_, AppState>,
    id: String,
    out: String,
    key: Option<String>,
    publisher: Option<String>,
) -> Result<Value, String> {
    let p = state
        .plugins
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| format!("no plugin {id}"))?;
    let work = work_dir(&state, "pack");
    copy_dir(&p.dir, &work, &|n| DEV_ONLY.contains(&n))?;
    let _ = std::fs::remove_file(work.join(opx::SIGNATURE_FILE));
    let signed = match key {
        Some(k) => Some(opx::sign(
            &work,
            &std::fs::read_to_string(&k).map_err(|e| format!("{k}: {e}"))?,
            publisher.as_deref().unwrap_or("unknown"),
        )?),
        None => None,
    };
    let r = opx::pack(&work, Path::new(&out));
    let _ = std::fs::remove_dir_all(&work);
    r?;
    Ok(json!({ "out": out, "signed": signed.is_some() }))
}

/// `opcode.exe --pack-plugin <dir> <out.opx> [<key file> <publisher>]` and
/// `opcode.exe --new-plugin-key <key file>` (prints the public key).
pub fn pack_cli() -> Option<i32> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let run = || -> Result<(), String> {
        match args.first().map(String::as_str) {
            Some("--new-plugin-key") => {
                let file = args.get(1).ok_or("usage: --new-plugin-key <file>")?;
                let (secret, public) = opx::generate_key()?;
                std::fs::write(file, secret).map_err(|e| e.to_string())?;
                println!("{public}");
                Ok(())
            }
            Some("--pack-plugin") => {
                let dir = PathBuf::from(
                    args.get(1)
                        .ok_or("usage: --pack-plugin <dir> <out.opx> [<key file> <publisher>]")?,
                );
                let out = PathBuf::from(args.get(2).ok_or("missing <out.opx>")?);
                if let Some(k) = args.get(3) {
                    let key = std::fs::read_to_string(k).map_err(|e| format!("{k}: {e}"))?;
                    opx::sign(
                        &dir,
                        &key,
                        args.get(4).map(String::as_str).unwrap_or("unknown"),
                    )?;
                }
                opx::pack(&dir, &out)
            }
            _ => Err(String::new()),
        }
    };
    match args.first().map(String::as_str) {
        Some("--new-plugin-key" | "--pack-plugin") => Some(match run() {
            Ok(()) => 0,
            Err(e) => {
                eprintln!("error: {e}");
                1
            }
        }),
        _ => None,
    }
}

// ---------- development workspaces ----------

/// Files of a dev workspace that are not part of the plugin.
const DEV_ONLY: &[&str] = &[
    "CLAUDE.md",
    "docs",
    "reference",
    "types",
    ".opcode-scaffold",
    ".claude",
    "node_modules",
    ".git",
];

/// Bundled resources (`plugin-api/`, `docs/`): next to the bundled plugins.
fn resources(state: &AppState) -> PathBuf {
    state
        .bundled_plugins
        .parent()
        .map(Path::to_path_buf)
        .unwrap_or_default()
}

pub fn valid_plugin_name(name: &str) -> Result<(), String> {
    let ok = name.len() >= 2
        && name.len() <= 64
        && name
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if ok {
        Ok(())
    } else {
        Err("Use 2–64 lowercase letters, digits and '-' (e.g. pe-imports).".into())
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScaffoldArgs {
    name: String,
    #[serde(default)]
    description: String,
    /// What the user asked for (written into CLAUDE.md).
    #[serde(default)]
    request: String,
    /// Contribution kinds the user picked (panel, command, language, ...).
    #[serde(default)]
    kinds: Vec<String>,
}

fn render(template: &str, vars: &[(&str, &str)]) -> String {
    let mut s = template.to_string();
    for (k, v) in vars {
        s = s.replace(&format!("{{{{{k}}}}}"), v);
    }
    s
}

/// Create `plugins-dev/<name>` with the scaffold, typings, guide, reference
/// plugins and CLAUDE.md. Returns the workspace folder.
pub fn scaffold(state: &AppState, args: &ScaffoldArgs) -> Result<PathBuf, String> {
    valid_plugin_name(&args.name)?;
    let dir = state.paths.dev_plugins.join(&args.name);
    if dir.exists() {
        return Err(format!(
            "a plugin workspace named {} already exists",
            args.name
        ));
    }
    let res = resources(state);
    let scaffold = res.join("plugin-api").join("scaffold");
    if !scaffold.is_dir() {
        return Err(format!(
            "plugin scaffold not found in {}",
            scaffold.display()
        ));
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let title: String = args
        .name
        .split('-')
        .map(|w| {
            let mut c = w.chars();
            c.next()
                .map(|f| f.to_uppercase().collect::<String>() + c.as_str())
                .unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ");
    let kinds = if args.kinds.is_empty() {
        "(not specified: choose what fits)".to_string()
    } else {
        args.kinds.join(", ")
    };
    let description = if args.description.is_empty() {
        args.request.lines().next().unwrap_or("").to_string()
    } else {
        args.description.clone()
    };
    let vars = [
        ("name", args.name.as_str()),
        ("title", title.as_str()),
        ("description", description.as_str()),
        ("request", args.request.as_str()),
        ("kinds", kinds.as_str()),
        ("apiVersion", API_VERSION),
    ];
    for f in ["CLAUDE.md", "extension.js"] {
        let t = std::fs::read_to_string(scaffold.join(format!("{f}.tmpl")))
            .map_err(|e| format!("{f}: {e}"))?;
        std::fs::write(dir.join(f), render(&t, &vars)).map_err(|e| e.to_string())?;
    }
    // The manifest as JSON (the description is user text).
    let manifest = json!({
        "$schema": "./types/plugin.schema.json",
        "id": args.name,
        "name": title,
        "description": description.chars().take(200).collect::<String>(),
        "version": "0.1.0",
        "publisher": "you",
        "engine": format!("^{API_VERSION}"),
        "main": "extension.js",
        "activationEvents": ["onStartupFinished"],
        "permissions": [],
        "contributes": {
            "commands": [{ "id": format!("{}.hello", args.name), "title": "Hello", "category": title }]
        }
    });
    let text = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())? + "\n";
    std::fs::write(dir.join("plugin.json"), text).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(dir.join("types")).map_err(|e| e.to_string())?;
    for f in ["index.ts", "theme-tokens.ts"] {
        std::fs::copy(
            res.join("plugin-api/src").join(f),
            dir.join("types").join(f),
        )
        .map_err(|e| format!("{f}: {e}"))?;
    }
    std::fs::copy(
        res.join("plugin-api/schema/plugin.schema.json"),
        dir.join("types/plugin.schema.json"),
    )
    .map_err(|e| format!("plugin.schema.json: {e}"))?;
    std::fs::create_dir_all(dir.join("docs")).map_err(|e| e.to_string())?;
    std::fs::copy(
        res.join("docs/PLUGIN_GUIDE.md"),
        dir.join("docs/PLUGIN_GUIDE.md"),
    )
    .map_err(|e| format!("PLUGIN_GUIDE.md: {e}"))?;
    copy_dir(
        &res.join("plugin-api/reference"),
        &dir.join("reference"),
        &|_| false,
    )?;
    // Snapshot of the generated plugin files, for "what did Claude change".
    let snap = dir.join(".opcode-scaffold");
    std::fs::create_dir_all(&snap).map_err(|e| e.to_string())?;
    for f in ["extension.js", "plugin.json"] {
        std::fs::copy(dir.join(f), snap.join(f)).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

#[tauri::command]
pub fn plugin_dev_scaffold(
    state: State<'_, AppState>,
    args: ScaffoldArgs,
) -> Result<Value, String> {
    let dir = scaffold(&state, &args)?;
    Ok(json!({ "id": args.name, "dir": dir }))
}

fn dev_dir(state: &AppState, id: &str) -> Result<PathBuf, String> {
    valid_plugin_name(id)?;
    let d = state.paths.dev_plugins.join(id);
    if d.join("plugin.json").is_file() {
        Ok(d)
    } else {
        Err(format!(
            "no plugin workspace {id} in {}",
            state.paths.dev_plugins.display()
        ))
    }
}

/// Manifest, files and permissions of a dev plugin (the UI adds a syntax
/// check of the main module).
pub fn validate(dir: &Path) -> Value {
    let api = semver::Version::parse(API_VERSION).expect("semver");
    let mut errors: Vec<String> = vec![];
    let mut warnings: Vec<String> = vec![];
    match plugins::load_manifest_with_warnings(dir, &api) {
        Ok((m, w)) => {
            warnings.extend(w);
            if m.id
                != dir
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default()
            {
                errors.push(format!("the id '{}' must equal the folder name", m.id));
            }
            if m.main.is_none()
                && m.contributes.commands.is_empty()
                && m.contributes.other.is_empty()
            {
                warnings.push("the plugin contributes nothing and has no main module".into());
            }
            for c in &m.contributes.commands {
                if !c.id.starts_with(&format!("{}.", m.id)) {
                    warnings.push(format!("command '{}' should start with '{}.'", c.id, m.id));
                }
            }
            if let Some(panels) = m.contributes.other.get("panels").and_then(|p| p.as_array()) {
                for p in panels {
                    if let Some(w) = p["webview"].as_str()
                        && plugins::resolve_inside(dir, w).is_none_or(|f| !f.is_file())
                    {
                        errors.push(format!(
                            "panel '{}': webview file '{w}' does not exist",
                            p["id"].as_str().unwrap_or("?")
                        ));
                    }
                }
            }
            if let Some(grammars) = m
                .contributes
                .other
                .get("grammars")
                .and_then(|g| g.as_array())
            {
                for g in grammars {
                    if let Some(p) = g["path"].as_str() {
                        match plugins::resolve_inside(dir, p).map(std::fs::read_to_string) {
                            Some(Ok(t)) => {
                                if let Err(e) = serde_json::from_str::<Value>(&t) {
                                    errors.push(format!("grammar {p}: not valid JSON ({e})"));
                                }
                            }
                            _ => errors.push(format!("grammar file '{p}' does not exist")),
                        }
                    }
                }
            }
            if m.permissions.iter().any(|p| p == "fs:any") {
                warnings.push(
                    "'fs:any' lets the plugin read and write any file; prefer 'fs:project'".into(),
                );
            }
        }
        Err(e) => errors.push(e),
    }
    json!({ "ok": errors.is_empty(), "errors": errors, "warnings": warnings })
}

#[tauri::command]
pub fn plugin_dev_validate(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    Ok(validate(&dev_dir(&state, &id)?))
}

/// The plugin's files with their scaffold version (for the diff view).
#[tauri::command]
pub fn plugin_dev_files(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let dir = dev_dir(&state, &id)?;
    let mut out = vec![];
    for rel in opx::files(&dir)? {
        let top = rel.split('/').next().unwrap_or("");
        if DEV_ONLY.contains(&top) {
            continue;
        }
        let text = std::fs::read(dir.join(&rel))
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default();
        let original = std::fs::read_to_string(dir.join(".opcode-scaffold").join(&rel)).ok();
        out.push(json!({ "path": rel, "text": text, "original": original }));
    }
    Ok(json!({ "dir": dir, "files": out }))
}

/// Keep: move the plugin (without the workspace extras) to the installed plugins.
#[tauri::command]
pub fn plugin_dev_keep(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Value, String> {
    let dir = dev_dir(&state, &id)?;
    let v = validate(&dir);
    if v["ok"] != true {
        return Err(format!("the plugin does not validate: {}", v["errors"]));
    }
    let dest = state.paths.user_plugins.join(&id);
    if dest.exists() {
        trash::delete(&dest)
            .or_else(|_| std::fs::remove_dir_all(&dest))
            .map_err(|e| e.to_string())?;
    }
    copy_dir(&dir, &dest, &|n| DEV_ONLY.contains(&n))?;
    trash::delete(&dir)
        .or_else(|_| std::fs::remove_dir_all(&dir))
        .map_err(|e| e.to_string())?;
    crate::ipc::rescan(&app, &state);
    Ok(json!({ "dir": dest }))
}

#[tauri::command]
pub fn plugin_dev_discard(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let dir = dev_dir(&state, &id)?;
    trash::delete(&dir)
        .or_else(|_| std::fs::remove_dir_all(&dir))
        .map_err(|e| e.to_string())?;
    let mut g = load_grants(&state);
    if g.remove(&id).is_some() {
        save_grants(&state, &g)?;
    }
    crate::ipc::rescan(&app, &state);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_names() {
        assert!(valid_plugin_name("pe-imports").is_ok());
        assert!(valid_plugin_name("6502-lang").is_ok());
        assert!(valid_plugin_name("Bad").is_err());
        assert!(valid_plugin_name("a").is_err());
        assert!(valid_plugin_name("../x").is_err());
    }

    #[test]
    fn templates_render() {
        assert_eq!(
            render(
                "id {{name}} v{{apiVersion}}",
                &[("name", "x"), ("apiVersion", "1.0.0")]
            ),
            "id x v1.0.0"
        );
    }

    /// The reference plugins shipped in every plugin workspace are valid.
    #[test]
    fn reference_plugins_validate() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../plugin-api/reference");
        let mut n = 0;
        for e in std::fs::read_dir(&root).unwrap().flatten() {
            let v = validate(&e.path());
            assert_eq!(v["ok"], true, "{}: {v}", e.path().display());
            assert_eq!(
                v["warnings"].as_array().map(Vec::len),
                Some(0),
                "{}: {v}",
                e.path().display()
            );
            n += 1;
        }
        assert_eq!(n, 3);
    }
}
