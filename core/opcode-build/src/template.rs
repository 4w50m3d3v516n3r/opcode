//! Project templates (`contributes.templates`, ADR-011 §10): a folder of
//! files with parameters. Rendering is a small Mustache subset that only
//! touches `{{identifier}}` tags of known variables, so C++ brace
//! initialisers such as `{{1, 2}}` pass through untouched.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::project::{PROJECT_FILE, ProjectFile, RunProfile};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDef {
    pub id: String,
    pub name: String,
    /// `C/C++` or `Assembly`.
    pub category: String,
    pub description: String,
    /// Template folder, relative to the plugin.
    pub dir: String,
    /// Architectures the project builds for (default both).
    #[serde(default = "both")]
    pub architectures: Vec<String>,
    #[serde(default)]
    pub parameters: Vec<ParamDef>,
    /// Files included only when a condition holds.
    #[serde(default)]
    pub files: Vec<FileRule>,
    /// MSYS2 packages (`{prefix}-boost`); optional `when` conditions.
    #[serde(default)]
    pub packages: Vec<PackageRule>,
    #[serde(default)]
    pub run: Vec<RunProfile>,
    /// Files opened after creation (rendered names).
    #[serde(default)]
    pub open: Vec<String>,
    /// Shown only when its requirement is met (spec: optional templates).
    #[serde(default)]
    pub optional: bool,
    /// Plugin folder; filled in when templates are collected.
    #[serde(default, skip_deserializing)]
    pub plugin_dir: PathBuf,
}

fn both() -> Vec<String> {
    vec!["x64".into(), "x86".into()]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParamDef {
    pub id: String,
    pub label: String,
    /// `string`, `boolean` or `enum`.
    #[serde(rename = "type", default = "string_type")]
    pub kind: String,
    #[serde(default)]
    pub default: Value,
    #[serde(default)]
    pub options: Vec<ParamOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

fn string_type() -> String {
    "string".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParamOption {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileRule {
    /// Path inside the template folder (forward slashes, unrendered).
    pub path: String,
    pub when: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum PackageRule {
    Name(String),
    When { name: String, when: String },
}

impl PackageRule {
    pub fn name(&self) -> &str {
        match self {
            Self::Name(n) | Self::When { name: n, .. } => n,
        }
    }
}

pub type Vars = BTreeMap<String, Value>;

fn truthy(v: Option<&Value>) -> bool {
    match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.is_empty() && s != "false",
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(_)) => true,
        _ => false,
    }
}

fn text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// `flag`, `!flag`, `key=value`, `key!=value`.
pub fn condition(cond: &str, vars: &Vars) -> bool {
    let c = cond.trim();
    if let Some((k, v)) = c.split_once("!=") {
        return vars.get(k.trim()).map(text).as_deref() != Some(v.trim());
    }
    if let Some((k, v)) = c.split_once('=') {
        return vars.get(k.trim()).map(text).as_deref() == Some(v.trim());
    }
    match c.strip_prefix('!') {
        Some(k) => !truthy(vars.get(k.trim())),
        None => truthy(vars.get(c)),
    }
}

fn is_ident(s: &str) -> bool {
    let mut ch = s.chars();
    ch.next()
        .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
        && ch.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Render sections (`{{#k}}…{{/k}}`, `{{^k}}…{{/k}}`) and variables (`{{k}}`)
/// for known keys only.
pub fn render(input: &str, vars: &Vars) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("{{") {
        let Some(len) = rest[start + 2..].find("}}") else {
            break;
        };
        let tag = &rest[start + 2..start + 2 + len];
        let after = start + 2 + len + 2;
        let (kind, key) = match tag.chars().next() {
            Some('#') => ('#', &tag[1..]),
            Some('^') => ('^', &tag[1..]),
            _ => (' ', tag),
        };
        if !is_ident(key) || (kind == ' ' && !vars.contains_key(key)) {
            out.push_str(&rest[..start + 2]);
            rest = &rest[start + 2..];
            continue;
        }
        out.push_str(&rest[..start]);
        if kind == ' ' {
            out.push_str(&text(&vars[key]));
            rest = &rest[after..];
            continue;
        }
        // Find the matching close tag (same key may nest).
        let open_a = format!("{{{{#{key}}}}}");
        let open_b = format!("{{{{^{key}}}}}");
        let close = format!("{{{{/{key}}}}}");
        let line_start = out.is_empty() || out.ends_with('\n');
        let newline = |s: &str| {
            if s.starts_with("\r\n") {
                2
            } else if s.starts_with('\n') {
                1
            } else {
                0
            }
        };
        // A tag alone on its line takes its line break with it.
        let open_nl = if line_start {
            newline(&rest[after..])
        } else {
            0
        };
        let body_start = after + open_nl;
        let mut depth = 1;
        let mut pos = body_start;
        let mut body_end = None;
        while let Some(i) = rest[pos..].find("{{") {
            let at = pos + i;
            let s = &rest[at..];
            if s.starts_with(&close) {
                depth -= 1;
                if depth == 0 {
                    body_end = Some(at);
                    break;
                }
                pos = at + close.len();
            } else if s.starts_with(&open_a) || s.starts_with(&open_b) {
                depth += 1;
                pos = at + open_a.len();
            } else {
                pos = at + 2;
            }
        }
        let Some(end) = body_end else {
            // Unclosed: leave the rest as is.
            out.push_str(&rest[start..]);
            return out;
        };
        let show = truthy(vars.get(key)) == (kind == '#');
        if show {
            out.push_str(&render(&rest[body_start..end], vars));
        }
        let mut next = end + close.len();
        let close_alone =
            rest[..end].ends_with('\n') && (next == rest.len() || newline(&rest[next..]) > 0);
        if close_alone {
            next += newline(&rest[next..]);
        }
        rest = &rest[next..];
    }
    out.push_str(rest);
    out
}

/// Variables for rendering: `name`, derived `nameIdent`/`NAME_UPPER`, every
/// parameter, and `<param>_<value>` booleans for enum parameters.
pub fn variables(
    def: &TemplateDef,
    name: &str,
    values: &serde_json::Map<String, Value>,
) -> Result<Vars, String> {
    let mut vars = Vars::new();
    vars.insert("name".into(), json!(name));
    let ident: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    vars.insert("nameIdent".into(), json!(ident));
    vars.insert("NAME_UPPER".into(), json!(ident.to_ascii_uppercase()));
    // Fresh GUIDs per project (COM class and interface ids).
    for i in 1..=2 {
        let g = new_guid(name, i);
        vars.insert(format!("guid{i}"), json!(guid_string(&g)));
        vars.insert(
            format!("guid{i}Braced"),
            json!(format!("{{{}}}", guid_string(&g))),
        );
        vars.insert(format!("guid{i}Init"), json!(guid_init(&g)));
    }
    for p in &def.parameters {
        let v = values
            .get(&p.id)
            .cloned()
            .unwrap_or_else(|| p.default.clone());
        match p.kind.as_str() {
            "boolean" => {
                vars.insert(p.id.clone(), json!(truthy(Some(&v))));
            }
            "enum" => {
                let s = text(&v);
                if !p.options.iter().any(|o| o.value == s) {
                    return Err(format!("{}: '{s}' is not one of the options", p.label));
                }
                for o in &p.options {
                    vars.insert(format!("{}_{}", p.id, o.value), json!(o.value == s));
                }
                vars.insert(p.id.clone(), json!(s));
            }
            _ => {
                vars.insert(p.id.clone(), json!(text(&v)));
            }
        }
    }
    Ok(vars)
}

/// A version-4 style GUID from the clock, the process, a counter and `seed`
/// (unique enough for sample COM ids; not cryptographic).
fn new_guid(seed: &str, n: u32) -> [u8; 16] {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut mix = |bytes: &[u8]| {
        for b in bytes {
            h = (h ^ *b as u64).wrapping_mul(0x100_0000_01b3);
        }
        h
    };
    mix(seed.as_bytes());
    mix(&nanos.to_le_bytes());
    mix(&std::process::id().to_le_bytes());
    mix(&COUNTER.fetch_add(1, Ordering::Relaxed).to_le_bytes());
    let a = mix(&n.to_le_bytes());
    let b = mix(&a.rotate_left(29).to_le_bytes());
    let mut g = [0u8; 16];
    g[..8].copy_from_slice(&a.to_le_bytes());
    g[8..].copy_from_slice(&b.to_le_bytes());
    g[6] = (g[6] & 0x0f) | 0x40; // version 4
    g[8] = (g[8] & 0x3f) | 0x80; // variant
    g
}

fn guid_string(g: &[u8; 16]) -> String {
    let hex =
        |r: std::ops::Range<usize>| g[r].iter().map(|b| format!("{b:02X}")).collect::<String>();
    format!(
        "{}-{}-{}-{}-{}",
        hex(0..4),
        hex(4..6),
        hex(6..8),
        hex(8..10),
        hex(10..16)
    )
}

/// `{0x12345678, 0x1234, 0x4abc, {0x80, ...}}` (C/C++ GUID initializer).
fn guid_init(g: &[u8; 16]) -> String {
    let d1 = u32::from_str_radix(&guid_string(g)[0..8], 16).unwrap_or(0);
    let d2 = u16::from_be_bytes([g[4], g[5]]);
    let d3 = u16::from_be_bytes([g[6], g[7]]);
    let d4: Vec<String> = g[8..].iter().map(|b| format!("0x{b:02x}")).collect();
    format!(
        "{{0x{d1:08x}, 0x{d2:04x}, 0x{d3:04x}, {{{}}}}}",
        d4.join(", ")
    )
}

pub fn valid_project_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 64 {
        return Err("Enter a name of 1–64 characters.".into());
    }
    if !name.starts_with(|c: char| c.is_ascii_alphabetic()) {
        return Err("The name must start with a letter.".into());
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(
            "Use letters, digits, '-' and '_' only (it becomes a CMake target and file names)."
                .into(),
        );
    }
    Ok(())
}

/// MSYS2 packages this template needs with these variables (`{prefix}` kept).
pub fn packages(def: &TemplateDef, vars: &Vars) -> Vec<String> {
    def.packages
        .iter()
        .filter(|p| match p {
            PackageRule::Name(_) => true,
            PackageRule::When { when, .. } => condition(when, vars),
        })
        .map(|p| p.name().to_string())
        .collect()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Created {
    pub root: PathBuf,
    pub files: Vec<PathBuf>,
    pub open: Vec<PathBuf>,
}

fn walk(dir: &Path, base: &Path, out: &mut Vec<String>) -> std::io::Result<()> {
    for e in std::fs::read_dir(dir)? {
        let p = e?.path();
        if p.is_dir() {
            walk(&p, base, out)?;
        } else if let Ok(rel) = p.strip_prefix(base) {
            out.push(rel.to_string_lossy().replace('\\', "/"));
        }
    }
    Ok(())
}

/// Create a project from a template in `dest` (must not exist or be empty).
pub fn create(
    def: &TemplateDef,
    dest: &Path,
    name: &str,
    values: &serde_json::Map<String, Value>,
) -> Result<Created, String> {
    valid_project_name(name)?;
    if dest.exists()
        && std::fs::read_dir(dest)
            .map(|mut d| d.next().is_some())
            .unwrap_or(true)
    {
        return Err(format!(
            "{} already exists and is not empty",
            dest.display()
        ));
    }
    let vars = variables(def, name, values)?;
    let src = def.plugin_dir.join(&def.dir);
    let mut files = Vec::new();
    walk(&src, &src, &mut files).map_err(|e| format!("template folder {}: {e}", src.display()))?;
    files.sort();
    std::fs::create_dir_all(dest).map_err(|e| format!("{}: {e}", dest.display()))?;
    let mut written = Vec::new();
    for rel in files {
        if def
            .files
            .iter()
            .any(|r| r.path == rel && !condition(&r.when, &vars))
        {
            continue;
        }
        let target = dest.join(render(&rel, &vars).replace('/', "\\"));
        if let Some(d) = target.parent() {
            std::fs::create_dir_all(d).map_err(|e| format!("{}: {e}", d.display()))?;
        }
        let bytes = std::fs::read(src.join(&rel)).map_err(|e| format!("{rel}: {e}"))?;
        let out = match String::from_utf8(bytes) {
            Ok(t) => render(&t, &vars).into_bytes(),
            Err(e) => e.into_bytes(), // binary (icons): copied as is
        };
        std::fs::write(&target, out).map_err(|e| format!("{}: {e}", target.display()))?;
        written.push(target);
    }
    if !dest.join("CMakePresets.json").exists() && dest.join("CMakeLists.txt").exists() {
        let archs: Vec<&str> = def.architectures.iter().map(String::as_str).collect();
        let p = dest.join("CMakePresets.json");
        let text = serde_json::to_string_pretty(&crate::cmake::presets(&archs)).unwrap_or_default();
        std::fs::write(&p, text + "\n").map_err(|e| format!("{}: {e}", p.display()))?;
        written.push(p);
    }
    let run: Vec<RunProfile> = def
        .run
        .iter()
        .filter_map(|r| {
            let t = render(&serde_json::to_string(r).ok()?, &vars);
            serde_json::from_str(&t).ok()
        })
        .collect();
    let project = ProjectFile {
        template: Some(def.id.clone()),
        gas_syntax: vars.get("gasSyntax").map(text),
        architectures: def.architectures.clone(),
        run,
        ..Default::default()
    };
    let p = dest.join(PROJECT_FILE);
    let text = serde_json::to_string_pretty(&project).unwrap_or_default();
    std::fs::write(&p, text + "\n").map_err(|e| format!("{}: {e}", p.display()))?;
    written.push(p);
    let open = def
        .open
        .iter()
        .map(|o| dest.join(render(o, &vars).replace('/', "\\")))
        .collect();
    Ok(Created {
        root: dest.to_path_buf(),
        files: written,
        open,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(pairs: &[(&str, Value)]) -> Vars {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.clone()))
            .collect()
    }

    #[test]
    fn renders_known_tags_and_leaves_cpp_alone() {
        let v = vars(&[
            ("name", json!("demo")),
            ("unicode", json!(true)),
            ("dll", json!(false)),
        ]);
        assert_eq!(render("project({{name}} C)", &v), "project(demo C)");
        assert_eq!(
            render("int a[2][2] = {{1, 2}, {3, 4}};", &v),
            "int a[2][2] = {{1, 2}, {3, 4}};"
        );
        assert_eq!(
            render("std::map<int,int> m{{1,2}}; {{unknown}}", &v),
            "std::map<int,int> m{{1,2}}; {{unknown}}"
        );
        assert_eq!(
            render("a{{#unicode}}W{{/unicode}}{{^unicode}}A{{/unicode}}", &v),
            "aW"
        );
        assert_eq!(render("{{#dll}}x{{/dll}}y", &v), "y");
        // Section lines vanish completely.
        assert_eq!(
            render(
                "one\n{{#unicode}}\nadd_definitions(-DUNICODE)\n{{/unicode}}\n{{#dll}}\nno\n{{/dll}}\ntwo\n",
                &v
            ),
            "one\nadd_definitions(-DUNICODE)\ntwo\n"
        );
        // Nesting, including the same key.
        assert_eq!(
            render(
                "{{#unicode}}a{{#dll}}b{{/dll}}{{#unicode}}c{{/unicode}}{{/unicode}}",
                &v
            ),
            "ac"
        );
    }

    #[test]
    fn guids_are_well_formed_and_consistent() {
        let g = new_guid("x", 1);
        let s = guid_string(&g);
        assert_eq!(s.len(), 36);
        assert_eq!(&s[14..15], "4", "version nibble: {s}");
        let init = guid_init(&g);
        assert!(
            init.starts_with(&format!("{{0x{}", s[0..8].to_ascii_lowercase())),
            "{init} vs {s}"
        );
        assert!(init.contains(&format!("0x{}", s[9..13].to_ascii_lowercase())));
        assert_ne!(guid_string(&new_guid("x", 1)), s, "fresh per call");
    }

    #[test]
    fn conditions() {
        let v = vars(&[("asio", json!("boost")), ("tests", json!(true))]);
        assert!(condition("asio=boost", &v));
        assert!(condition("asio!=standalone", &v));
        assert!(condition("tests", &v));
        assert!(!condition("!tests", &v));
        assert!(!condition("missing", &v));
    }

    #[test]
    fn creates_a_project_with_presets_and_project_file() {
        let base = std::env::temp_dir().join(format!("opcode-template-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let tdir = base.join("plugin/templates/t");
        std::fs::create_dir_all(tdir.join("src")).unwrap();
        std::fs::write(tdir.join("CMakeLists.txt"), "project({{name}} C)\n").unwrap();
        std::fs::write(tdir.join("src/{{name}}.c"), "int main(void){return 0;}\n").unwrap();
        std::fs::write(tdir.join("src/boost.cpp"), "boost\n").unwrap();
        std::fs::write(tdir.join("app.ico"), [0u8, 0, 1, 0, 0xff, 0xfe]).unwrap();
        let def: TemplateDef = serde_json::from_value(json!({
            "id": "t", "name": "T", "category": "C/C++", "description": "d", "dir": "templates/t",
            "parameters": [{ "id": "asio", "label": "ASIO", "type": "enum", "default": "standalone",
                             "options": [{ "value": "boost", "label": "Boost" }, { "value": "standalone", "label": "Standalone" }] }],
            "files": [{ "path": "src/boost.cpp", "when": "asio=boost" }],
            "packages": ["{prefix}-cmake", { "name": "{prefix}-boost", "when": "asio=boost" }],
            "run": [{ "name": "Run {{name}}", "target": "{{name}}" }],
            "open": ["src/{{name}}.c"]
        }))
        .unwrap();
        let def = TemplateDef {
            plugin_dir: base.join("plugin"),
            ..def
        };
        let dest = base.join("out/demo");
        let c = create(&def, &dest, "demo", &serde_json::Map::new()).unwrap();
        assert!(dest.join("src/demo.c").is_file());
        assert!(
            !dest.join("src/boost.cpp").exists(),
            "conditional file left out"
        );
        assert_eq!(
            std::fs::read(dest.join("app.ico")).unwrap(),
            [0u8, 0, 1, 0, 0xff, 0xfe]
        );
        assert_eq!(
            std::fs::read_to_string(dest.join("CMakeLists.txt")).unwrap(),
            "project(demo C)\n"
        );
        assert!(dest.join("CMakePresets.json").is_file());
        let pf: ProjectFile =
            serde_json::from_str(&std::fs::read_to_string(dest.join(PROJECT_FILE)).unwrap())
                .unwrap();
        assert_eq!(pf.run[0].target.as_deref(), Some("demo"));
        assert_eq!(pf.run[0].name, "Run demo");
        assert_eq!(c.open, vec![dest.join("src\\demo.c")]);
        let v = variables(&def, "demo", &serde_json::Map::new()).unwrap();
        assert_eq!(packages(&def, &v), ["{prefix}-cmake"]);
        // Not into a non-empty folder, and names are checked.
        assert!(create(&def, &dest, "demo", &serde_json::Map::new()).is_err());
        assert!(create(&def, &base.join("x"), "1bad", &serde_json::Map::new()).is_err());
        let mut bad = serde_json::Map::new();
        bad.insert("asio".into(), json!("nope"));
        assert!(create(&def, &base.join("y"), "ok", &bad).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}
