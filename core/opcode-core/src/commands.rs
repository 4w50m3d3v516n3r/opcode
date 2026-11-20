//! The Command Bus registry. Every user-visible action is a command with a
//! string id, metadata and an owner that says where its handler runs.
//!
//! Core-owned commands run their Rust handler directly. Everything else
//! (UI handlers and plugin handlers) is *remote*: the registry only resolves
//! the descriptor and the app layer forwards the call to the webview.

use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, RwLock};

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub type HandlerFuture = Pin<Box<dyn Future<Output = Result<Value, String>> + Send>>;
pub type CoreHandler = Arc<dyn Fn(Value) -> HandlerFuture + Send + Sync>;

/// Wrap a synchronous closure as a core handler.
pub fn sync_handler<F>(f: F) -> CoreHandler
where
    F: Fn(Value) -> Result<Value, String> + Send + Sync + 'static,
{
    Arc::new(move |args| {
        let result = f(args);
        Box::pin(async move { result })
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Owner {
    Core,
    Webview,
    Plugin { plugin: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandDescriptor {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args_schema: Option<Value>,
    pub owner: Owner,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum CommandError {
    #[error("command '{0}' is not registered")]
    NotFound(String),
    #[error("command '{0}' is already registered by {1}")]
    Duplicate(String, String),
    #[error("invalid arguments for '{0}': {1}")]
    InvalidArgs(String, String),
    #[error("invalid argsSchema for '{0}': {1}")]
    InvalidSchema(String, String),
}

pub enum Dispatch {
    Core(CoreHandler),
    Remote(CommandDescriptor),
}

struct Entry {
    descriptor: CommandDescriptor,
    handler: Option<CoreHandler>,
    args_validator: Option<Arc<jsonschema::Validator>>,
    /// Declared statically (core or a plugin manifest). Survives webview
    /// reloads; dynamic registrations do not.
    declared: bool,
}

#[derive(Default)]
pub struct CommandBus {
    entries: RwLock<HashMap<String, Entry>>,
}

fn owner_label(owner: &Owner) -> String {
    match owner {
        Owner::Core => "core".into(),
        Owner::Webview => "the UI".into(),
        Owner::Plugin { plugin } => format!("plugin '{plugin}'"),
    }
}

impl CommandBus {
    pub fn new() -> Self {
        Self::default()
    }

    fn make_entry(
        descriptor: CommandDescriptor,
        handler: Option<CoreHandler>,
        declared: bool,
    ) -> Result<Entry, CommandError> {
        let args_validator = match &descriptor.args_schema {
            Some(schema) => {
                Some(Arc::new(crate::compile_schema(schema).map_err(|e| {
                    CommandError::InvalidSchema(descriptor.id.clone(), e)
                })?))
            }
            None => None,
        };
        Ok(Entry {
            descriptor,
            handler,
            args_validator,
            declared,
        })
    }

    /// Register a command implemented in Rust.
    pub fn register_core(
        &self,
        mut descriptor: CommandDescriptor,
        handler: CoreHandler,
    ) -> Result<(), CommandError> {
        descriptor.owner = Owner::Core;
        let mut entries = self.entries.write().unwrap();
        if let Some(existing) = entries.get(&descriptor.id) {
            return Err(CommandError::Duplicate(
                descriptor.id,
                owner_label(&existing.descriptor.owner),
            ));
        }
        let id = descriptor.id.clone();
        entries.insert(id, Self::make_entry(descriptor, Some(handler), true)?);
        Ok(())
    }

    /// Register a command whose handler lives in the webview (UI or plugin).
    ///
    /// `declared` is true for commands from plugin manifests. A remote
    /// registration may replace another remote registration of the same
    /// owner (re-registration after reload or plugin restart) but never a core
    /// command or a command owned by someone else.
    pub fn register_remote(
        &self,
        descriptor: CommandDescriptor,
        declared: bool,
    ) -> Result<(), CommandError> {
        if descriptor.owner == Owner::Core {
            return Err(CommandError::Duplicate(
                descriptor.id,
                "core (remote registration cannot claim core)".into(),
            ));
        }
        let mut entries = self.entries.write().unwrap();
        let mut keep_declared = declared;
        if let Some(existing) = entries.get(&descriptor.id) {
            if existing.descriptor.owner != descriptor.owner {
                return Err(CommandError::Duplicate(
                    descriptor.id,
                    owner_label(&existing.descriptor.owner),
                ));
            }
            keep_declared |= existing.declared;
        }
        let id = descriptor.id.clone();
        entries.insert(id, Self::make_entry(descriptor, None, keep_declared)?);
        Ok(())
    }

    pub fn unregister(&self, id: &str) {
        let mut entries = self.entries.write().unwrap();
        if entries.get(id).is_some_and(|e| !e.declared) {
            entries.remove(id);
        }
    }

    /// Drop every remote registration that was not declared statically.
    /// Called when the webview (re)starts.
    pub fn reset_dynamic(&self) {
        self.entries.write().unwrap().retain(|_, e| e.declared);
    }

    /// Remove everything owned by `plugin`, including declared commands.
    /// Called when the plugin set is rescanned.
    pub fn remove_plugin(&self, plugin: &str) {
        self.entries.write().unwrap().retain(
            |_, e| !matches!(&e.descriptor.owner, Owner::Plugin { plugin: p } if p == plugin),
        );
    }

    pub fn list(&self) -> Vec<CommandDescriptor> {
        let mut list: Vec<_> = self
            .entries
            .read()
            .unwrap()
            .values()
            .map(|e| e.descriptor.clone())
            .collect();
        list.sort_by(|a, b| a.id.cmp(&b.id));
        list
    }

    pub fn get(&self, id: &str) -> Option<CommandDescriptor> {
        self.entries
            .read()
            .unwrap()
            .get(id)
            .map(|e| e.descriptor.clone())
    }

    /// Look up a command and validate its arguments.
    pub fn resolve(&self, id: &str, args: &Value) -> Result<Dispatch, CommandError> {
        let entries = self.entries.read().unwrap();
        let entry = entries
            .get(id)
            .ok_or_else(|| CommandError::NotFound(id.to_string()))?;
        if let Some(validator) = &entry.args_validator
            && let Some(err) = crate::validation_errors(validator, args)
        {
            return Err(CommandError::InvalidArgs(id.to_string(), err));
        }
        Ok(match &entry.handler {
            Some(h) => Dispatch::Core(h.clone()),
            None => Dispatch::Remote(entry.descriptor.clone()),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn desc(id: &str, owner: Owner) -> CommandDescriptor {
        CommandDescriptor {
            id: id.into(),
            title: id.into(),
            category: None,
            description: None,
            args_schema: None,
            owner,
        }
    }

    #[tokio::test]
    async fn core_command_runs_handler() {
        let bus = CommandBus::new();
        bus.register_core(
            desc("math.double", Owner::Core),
            sync_handler(|v| Ok(json!(v.as_i64().unwrap() * 2))),
        )
        .unwrap();
        let Dispatch::Core(h) = bus.resolve("math.double", &json!(21)).unwrap() else {
            panic!("expected core")
        };
        assert_eq!(h(json!(21)).await.unwrap(), json!(42));
    }

    #[test]
    fn remote_command_resolves_to_descriptor() {
        let bus = CommandBus::new();
        bus.register_remote(desc("ui.thing", Owner::Webview), false)
            .unwrap();
        assert!(
            matches!(bus.resolve("ui.thing", &Value::Null).unwrap(), Dispatch::Remote(d) if d.id == "ui.thing")
        );
    }

    #[test]
    fn unknown_command_is_not_found() {
        let bus = CommandBus::new();
        assert!(matches!(
            bus.resolve("nope", &Value::Null),
            Err(CommandError::NotFound(_))
        ));
    }

    #[test]
    fn cannot_steal_another_owners_command() {
        let bus = CommandBus::new();
        bus.register_core(desc("a", Owner::Core), sync_handler(|_| Ok(Value::Null)))
            .unwrap();
        assert!(
            bus.register_remote(desc("a", Owner::Webview), false)
                .is_err()
        );
        bus.register_remote(desc("b", Owner::Plugin { plugin: "x".into() }), true)
            .unwrap();
        assert!(
            bus.register_remote(desc("b", Owner::Plugin { plugin: "y".into() }), false)
                .is_err()
        );
        // Same owner may re-register.
        bus.register_remote(desc("b", Owner::Plugin { plugin: "x".into() }), false)
            .unwrap();
    }

    #[test]
    fn reset_dynamic_keeps_declared() {
        let bus = CommandBus::new();
        bus.register_remote(desc("declared", Owner::Plugin { plugin: "p".into() }), true)
            .unwrap();
        bus.register_remote(desc("dynamic", Owner::Webview), false)
            .unwrap();
        // Re-registering a declared command at runtime keeps it declared.
        bus.register_remote(
            desc("declared", Owner::Plugin { plugin: "p".into() }),
            false,
        )
        .unwrap();
        bus.reset_dynamic();
        let ids: Vec<_> = bus.list().into_iter().map(|d| d.id).collect();
        assert_eq!(ids, vec!["declared"]);
        bus.remove_plugin("p");
        assert!(bus.list().is_empty());
    }

    #[test]
    fn args_are_validated() {
        let bus = CommandBus::new();
        let mut d = desc("typed", Owner::Webview);
        d.args_schema = Some(
            json!({"type": "object", "required": ["n"], "properties": {"n": {"type": "integer"}}}),
        );
        bus.register_remote(d, false).unwrap();
        assert!(bus.resolve("typed", &json!({"n": 1})).is_ok());
        assert!(matches!(
            bus.resolve("typed", &json!({"n": "x"})),
            Err(CommandError::InvalidArgs(..))
        ));
    }
}
