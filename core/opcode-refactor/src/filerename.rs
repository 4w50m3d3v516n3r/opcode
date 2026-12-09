//! File rename and move with `#include` fixup (R1): the engine's
//! `includes/rename` finds the directives to respell, this module adds the
//! CMake source lists and turns everything into a plan whose first operation
//! renames the file.

use std::path::{Component, Path, PathBuf};

use serde::Deserialize;
use serde_json::{Value, json};

use crate::compiledb::CompileDb;
use crate::paths::{key, path_to_uri};
use crate::plan::BaseReader;
use crate::rename::{
    Converted, EngineEdit, EngineNote, EngineParse, EngineRename, EngineSymbol, convert,
};

/// The answer of `includes/rename`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineIncludes {
    pub edits: Vec<EngineEdit>,
    pub notes: Vec<EngineNote>,
    pub parses: Vec<EngineParse>,
}

/// The extensions whose files are C or C++ (and can include or be included).
pub const CXX_EXTENSIONS: &[&str] = &[
    "c", "cc", "cpp", "cxx", "c++", "h", "hh", "hpp", "hxx", "h++", "inl", "ipp", "tpp",
];

pub fn is_cxx(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| CXX_EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

/// Checks the new path: a C/C++ file name that does not exist yet.
pub fn validate(from: &Path, to: &Path, exists: impl Fn(&Path) -> bool) -> Result<(), String> {
    if key(from) == key(to) {
        return Err(if from == to {
            "The new name is the same as the old one.".into()
        } else {
            "Only the case of the name changes; rename it in the Explorer.".into()
        });
    }
    let name = to.file_name().and_then(|n| n.to_str()).unwrap_or_default();
    if name.is_empty() || name.contains(['<', '>', '"', '|', '?', '*', ':']) {
        return Err(format!("'{name}' is not a valid file name."));
    }
    if exists(to) {
        return Err(format!("{} already exists.", to.display()));
    }
    Ok(())
}

/// The params of `includes/rename`.
pub fn engine_params(
    from: &Path,
    to: &Path,
    files: &[PathBuf],
    overlays: &[(PathBuf, String)],
    configs: &[CompileDb],
    driver: Option<&Path>,
) -> Value {
    json!({
        "from": from,
        "to": to,
        "files": files,
        "configs": configs.iter().map(|c| &c.config).collect::<Vec<_>>(),
        "driver": driver,
        "overlays": overlays.iter().map(|(p, t)| json!({"path": p, "text": t})).collect::<Vec<_>>(),
    })
}

/// `target` relative to the directory `base`, with '/'; None across drives.
pub fn relative(target: &Path, base: &Path) -> Option<String> {
    let parts = |p: &Path| -> Vec<String> {
        p.components()
            .filter(|c| !matches!(c, Component::RootDir | Component::CurDir))
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect()
    };
    let (t, b) = (parts(target), parts(base));
    if t.is_empty() || b.is_empty() || !t[0].eq_ignore_ascii_case(&b[0]) {
        return None;
    }
    let common = t
        .iter()
        .zip(&b)
        .take_while(|(x, y)| x.eq_ignore_ascii_case(y))
        .count();
    let mut out: Vec<String> = std::iter::repeat_n("..".to_string(), b.len() - common).collect();
    out.extend(t[common..].iter().cloned());
    Some(out.join("/"))
}

/// Edits to a CMake file (`CMakeLists.txt` or `*.cmake`) that name `from`
/// relative to its folder, alone or after `${CMAKE_CURRENT_SOURCE_DIR}/` or
/// `${CMAKE_CURRENT_LIST_DIR}/`.
pub fn cmake_edits(cmake: &Path, text: &str, from: &Path, to: &Path) -> Vec<EngineEdit> {
    let Some(dir) = cmake.parent() else {
        return vec![];
    };
    let (Some(old), Some(new)) = (relative(from, dir), relative(to, dir)) else {
        return vec![];
    };
    let bounded_before = |i: usize| {
        let before = &text[..i];
        before.is_empty()
            || before.ends_with(|c: char| c.is_whitespace() || c == '(' || c == '"')
            || before.ends_with("${CMAKE_CURRENT_SOURCE_DIR}/")
            || before.ends_with("${CMAKE_CURRENT_LIST_DIR}/")
    };
    let bounded_after = |i: usize| {
        text[i..].is_empty()
            || text[i..].starts_with(|c: char| c.is_whitespace() || c == ')' || c == '"')
    };
    let mut out = vec![];
    for (i, _) in text.match_indices(&old) {
        if bounded_before(i) && bounded_after(i + old.len()) && !in_comment(text, i) {
            out.push(EngineEdit {
                path: cmake.to_path_buf(),
                offset: i,
                length: old.len(),
                new_text: new.clone(),
                kind: "code".into(),
                selected: true,
            });
        }
    }
    out
}

/// The edit that lists a new source `new` in a CMake file: right after the
/// first of `siblings` it names (its header, or another file of the same
/// folder), in the same spelling style. None when it names none of them
/// (a glob, or another target).
pub fn cmake_add_source(
    cmake: &Path,
    text: &str,
    new: &Path,
    siblings: &[PathBuf],
) -> Option<EngineEdit> {
    let dir = cmake.parent()?;
    let new_rel = relative(new, dir)?;
    if !cmake_edits(cmake, text, new, new).is_empty() {
        return None; // already listed
    }
    for s in siblings {
        if let Some(e) = cmake_edits(cmake, text, s, s).into_iter().next() {
            let prefix = &text[..e.offset];
            let dir_var = ["${CMAKE_CURRENT_SOURCE_DIR}/", "${CMAKE_CURRENT_LIST_DIR}/"]
                .into_iter()
                .find(|v| prefix.ends_with(v))
                .unwrap_or("");
            return Some(EngineEdit {
                path: cmake.to_path_buf(),
                offset: e.offset + e.length,
                length: 0,
                new_text: format!(" {dir_var}{new_rel}"),
                kind: "code".into(),
                selected: true,
            });
        }
    }
    None
}

/// Whether `i` is after a `#` on its line (a CMake comment; quotes ignored).
fn in_comment(text: &str, i: usize) -> bool {
    let line = text[..i].rsplit('\n').next().unwrap_or("");
    line.contains('#')
}

/// The plan's workspace edit: rename `from` to `to` first, then the include
/// and CMake edits (those in `from` apply to `to`).
pub fn convert_file_rename(
    answer: EngineIncludes,
    cmake: Vec<EngineEdit>,
    from: &Path,
    to: &Path,
    base: &dyn BaseReader,
) -> Result<Converted, String> {
    let name = |p: &Path| {
        p.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default()
    };
    let mut edits = answer.edits;
    edits.extend(cmake);
    let r = EngineRename {
        symbol: EngineSymbol {
            name: name(from),
            new_name: name(to),
            kind: "file".into(),
            declarations: vec![],
        },
        edits,
        notes: answer.notes,
        parses: answer.parses,
        creates: vec![],
    };
    let mut c = convert(&r, base)?;
    let (from_uri, to_uri) = (path_to_uri(from), path_to_uri(to));
    let mut changes = vec![json!({"kind": "rename", "oldUri": from_uri, "newUri": to_uri})];
    if let Some(map) = c.edit["changes"].as_object() {
        for (uri, list) in map {
            let uri = if key(&crate::paths::uri_to_path(uri).unwrap_or_default()) == key(from) {
                to_uri.clone()
            } else {
                uri.clone()
            };
            changes.push(json!({"textDocument": {"uri": uri, "version": null}, "edits": list}));
        }
    }
    c.edit = json!({ "documentChanges": changes });
    for m in &mut c.marks {
        if m.key == key(from) {
            m.key = key(to);
        }
    }
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::{Origin, files_from_workspace_edit};

    #[test]
    fn relative_paths_with_forward_slashes() {
        let r = |a: &str, b: &str| relative(Path::new(a), Path::new(b));
        assert_eq!(r(r"C:\p\src\new.h", r"C:\p\src").as_deref(), Some("new.h"));
        assert_eq!(
            r(r"C:\p\include\geo\new.h", r"C:\p\tests").as_deref(),
            Some("../include/geo/new.h")
        );
        assert_eq!(
            r(r"c:\P\Src\a.h", r"C:\p\src\sub").as_deref(),
            Some("../a.h")
        );
        assert_eq!(r(r"D:\x\a.h", r"C:\p"), None);
    }

    #[test]
    fn cmake_lists_name_the_file_relative_to_their_folder() {
        let cm = Path::new(r"C:\p\CMakeLists.txt");
        let text = "add_executable(app src/main.cpp src/old.cpp)\n\
                    target_sources(app PRIVATE \"${CMAKE_CURRENT_SOURCE_DIR}/src/old.cpp\")\n\
                    # src/old.cpp was split\n\
                    set(X src/old.cpp.in xsrc/old.cpp)\n";
        let edits = cmake_edits(
            cm,
            text,
            Path::new(r"C:\p\src\old.cpp"),
            Path::new(r"C:\p\lib\new.cpp"),
        );
        let at: Vec<&str> = edits
            .iter()
            .map(|e| &text[e.offset..e.offset + e.length])
            .collect();
        assert_eq!(at, vec!["src/old.cpp", "src/old.cpp"]);
        assert!(edits.iter().all(|e| e.new_text == "lib/new.cpp"));
        let sub = cmake_edits(
            Path::new(r"C:\p\src\CMakeLists.txt"),
            "add_library(x old.cpp)",
            Path::new(r"C:\p\src\old.cpp"),
            Path::new(r"C:\p\src\new.cpp"),
        );
        assert_eq!(sub.len(), 1);
        assert_eq!(sub[0].new_text, "new.cpp");
    }

    #[test]
    fn a_new_source_is_listed_after_its_header_or_a_sibling() {
        let cmake = PathBuf::from(r"C:\p\CMakeLists.txt");
        let text = "add_executable(app src/main.cpp src/shape.h) # src/util.h\n";
        let new = PathBuf::from(r"C:\p\src\shape.cpp");
        let e =
            cmake_add_source(&cmake, text, &new, &[PathBuf::from(r"C:\p\src\shape.h")]).unwrap();
        assert_eq!(
            e.offset,
            text.find(" src/shape.h)").unwrap() + " src/shape.h".len()
        );
        assert_eq!(e.new_text, " src/shape.cpp");
        // Not the header: another source of the folder.
        let text = "add_library(lib ${CMAKE_CURRENT_SOURCE_DIR}/src/main.cpp)\n";
        let e = cmake_add_source(
            &cmake,
            text,
            &new,
            &[
                PathBuf::from(r"C:\p\src\shape.h"),
                PathBuf::from(r"C:\p\src\main.cpp"),
            ],
        )
        .unwrap();
        assert_eq!(e.new_text, " ${CMAKE_CURRENT_SOURCE_DIR}/src/shape.cpp");
        // Already listed, or nothing to go by.
        assert!(
            cmake_add_source(
                &cmake,
                "add_executable(app src/shape.cpp src/main.cpp)",
                &new,
                &[PathBuf::from(r"C:\p\src\main.cpp")]
            )
            .is_none()
        );
        assert!(
            cmake_add_source(
                &cmake,
                "file(GLOB SRC src/*.cpp)",
                &new,
                &[PathBuf::from(r"C:\p\src\main.cpp")]
            )
            .is_none()
        );
    }

    #[test]
    fn validates_the_new_path() {
        let no = |_: &Path| false;
        let a = Path::new(r"C:\p\a.h");
        assert!(validate(a, Path::new(r"C:\p\b.h"), no).is_ok());
        assert!(
            validate(a, Path::new(r"C:\p\A.h"), no).is_err(),
            "same file"
        );
        assert!(validate(a, Path::new(r"C:\p\b?.h"), no).is_err());
        assert!(
            validate(a, Path::new(r"C:\p\b.h"), |_| true).is_err(),
            "exists"
        );
        assert!(is_cxx(Path::new("x.HPP")) && !is_cxx(Path::new("CMakeLists.txt")));
    }

    struct Texts(Vec<(PathBuf, String)>);
    impl BaseReader for Texts {
        fn read(&self, path: &Path) -> (Option<String>, Origin) {
            (
                self.0
                    .iter()
                    .find(|(p, _)| key(p) == key(path))
                    .map(|(_, t)| t.clone()),
                Origin::Disk,
            )
        }
    }

    #[test]
    fn the_plan_renames_the_file_and_edits_the_moved_text() {
        let (old, new) = (
            PathBuf::from(r"C:\p\src\old.h"),
            PathBuf::from(r"C:\p\inc\old.h"),
        );
        let main = PathBuf::from(r"C:\p\src\main.cpp");
        let base = Texts(vec![
            (old.clone(), "#include \"util.h\"\n".into()),
            (main.clone(), "#include \"old.h\"\n".into()),
        ]);
        let answer: EngineIncludes = serde_json::from_value(json!({
            "edits": [
                {"path": main, "offset": 9, "length": 7, "newText": "\"../inc/old.h\"", "kind": "code", "selected": true},
                {"path": old, "offset": 9, "length": 8, "newText": "\"../src/util.h\"", "kind": "code", "selected": true}
            ],
            "notes": [], "parses": [{"config": "", "file": main, "ok": true, "errors": 0}]
        }))
        .unwrap();
        let c = convert_file_rename(answer, vec![], &old, &new, &base).unwrap();
        let files = files_from_workspace_edit(&c.edit, &base).unwrap();
        let by = |p: &Path| files.iter().find(|f| key(&f.path) == key(p)).unwrap();
        assert_eq!(by(&old).after, None);
        assert_eq!(
            by(&new).after.as_deref(),
            Some("#include \"../src/util.h\"\n")
        );
        assert_eq!(by(&new).renamed_from.as_deref(), Some(old.as_path()));
        assert_eq!(
            by(&main).after.as_deref(),
            Some("#include \"../inc/old.h\"\n")
        );
        assert!(c.parsed);
    }
}
