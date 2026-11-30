use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

use opcode_core::API_VERSION;
use opcode_core::commands::CommandBus;
use opcode_core::paths::AppPaths;
use opcode_core::plugins::{self, PluginProblem, PluginSet};
use opcode_core::settings::Settings;
use serde_json::Value;
use tokio::sync::oneshot;

/// How long a remote (webview/plugin) command may take before the caller
/// gets a timeout. Long work should report through the Task API instead.
pub const REMOTE_COMMAND_TIMEOUT: Duration = Duration::from_secs(30);

pub struct Bench {
    pub started: Instant,
    pub out: PathBuf,
}

pub struct AppState {
    pub paths: AppPaths,
    pub bundled_plugins: PathBuf,
    pub bus: CommandBus,
    pub settings: Mutex<Settings>,
    pub plugins: RwLock<PluginSet>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next_call: AtomicU64,
    pub bench: Option<Bench>,
    pub ready: AtomicBool,
}

impl AppState {
    pub fn new(paths: AppPaths, bundled_plugins: PathBuf, bench: Option<Bench>) -> Self {
        let settings = Settings::load(&paths.settings_file, opcode_core::settings::core_schema());
        let state = Self {
            paths,
            bundled_plugins,
            bus: CommandBus::new(),
            settings: Mutex::new(settings),
            plugins: RwLock::new(PluginSet::default()),
            pending: Mutex::new(HashMap::new()),
            next_call: AtomicU64::new(1),
            bench,
            ready: AtomicBool::new(false),
        };
        state.load_plugins();
        state
    }

    /// (Re)discover plugins and register their static contributions.
    /// No plugin code runs here.
    pub fn load_plugins(&self) {
        let roots = [
            (self.bundled_plugins.clone(), plugins::PluginSource::Bundled),
            (self.paths.user_plugins.clone(), plugins::PluginSource::User),
            (self.paths.dev_plugins.clone(), plugins::PluginSource::Dev),
        ];
        let mut set = plugins::discover(&roots, API_VERSION);

        let mut previous = self.plugins.write().unwrap();
        let mut settings = self.settings.lock().unwrap();
        for old in &previous.plugins {
            self.bus.remove_plugin(&old.manifest.id);
            if let Some(cfg) = &old.manifest.contributes.configuration {
                settings.remove_schema_keys(cfg.properties.keys());
            }
        }

        let mut extra_problems = Vec::new();
        for p in &set.plugins {
            let m = &p.manifest;
            for desc in m.command_descriptors() {
                if let Err(e) = self.bus.register_remote(desc, true) {
                    extra_problems.push(PluginProblem {
                        dir: p.dir.clone(),
                        plugin: Some(m.id.clone()),
                        message: e.to_string(),
                    });
                }
            }
            if let Some(cfg) = &m.contributes.configuration {
                for d in settings.add_schema(cfg.properties.clone()) {
                    extra_problems.push(PluginProblem {
                        dir: p.dir.clone(),
                        plugin: Some(m.id.clone()),
                        message: format!("setting {}: {}", d.key.unwrap_or_default(), d.message),
                    });
                }
            }
        }
        set.problems.extend(extra_problems);
        *previous = set;
    }

    pub fn begin_remote_call(&self) -> (u64, oneshot::Receiver<Result<Value, String>>) {
        let id = self.next_call.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().unwrap().insert(id, tx);
        (id, rx)
    }

    pub fn finish_remote_call(&self, id: u64, result: Result<Value, String>) -> bool {
        match self.pending.lock().unwrap().remove(&id) {
            Some(tx) => tx.send(result).is_ok(),
            None => false,
        }
    }

    pub fn cancel_remote_call(&self, id: u64) {
        self.pending.lock().unwrap().remove(&id);
    }

    /// Fail every in-flight remote call (the webview reloaded, so nobody
    /// will answer them).
    pub fn fail_all_remote_calls(&self, reason: &str) {
        for (_, tx) in self.pending.lock().unwrap().drain() {
            let _ = tx.send(Err(reason.to_string()));
        }
    }
}
