//! Input checks and output parsing for the CLI commands the proxy sends.

/// `rax`, or `xmm0.v4_float[2]` for a vector lane.
pub fn register_lvalue(
    name: &str,
    lane: Option<&str>,
    index: Option<u64>,
) -> Result<String, String> {
    let ident = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !ident(name) {
        return Err(format!("invalid register name {name:?}"));
    }
    match lane {
        None => Ok(format!("${name}")),
        Some(l) if ident(l) => match index {
            Some(i) => Ok(format!("${name}.{l}[{i}]")),
            None => Ok(format!("${name}.{l}")),
        },
        Some(l) => Err(format!("invalid lane {l:?}")),
    }
}

/// A value or expression for one CLI command: no line breaks or command
/// separators.
pub fn check_value(v: &str) -> Result<(), String> {
    if v.trim().is_empty() {
        return Err("empty value".into());
    }
    if v.contains(['\n', '\r']) {
        return Err("the value must be on one line".into());
    }
    Ok(())
}

/// `0x7ff6...` or decimal.
pub fn address(s: &str) -> Result<u64, String> {
    let t = s.trim();
    let parsed = match t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        Some(h) => u64::from_str_radix(h, 16),
        None => t.parse(),
    };
    parsed.map_err(|_| format!("not an address: {s}"))
}

/// An explicit location (`-source "C:/p/a.asm" -line 12`), robust to spaces.
pub fn explicit_location(path: &str, line: u64) -> Result<String, String> {
    if path.contains(['"', '\n', '\r']) {
        return Err(format!("unsupported path {path:?}"));
    }
    Ok(format!(
        "-source \"{}\" -line {line}",
        path.replace('\\', "/")
    ))
}

/// "Hardware watchpoint 3: counter" → 3.
pub fn watchpoint_number(out: &str) -> Option<u64> {
    let i = out.find("atchpoint ")?;
    out[i + 10..]
        .split(|c: char| !c.is_ascii_digit())
        .next()
        .and_then(|n| n.parse().ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lvalues_and_values() {
        assert_eq!(register_lvalue("rax", None, None).unwrap(), "$rax");
        assert_eq!(
            register_lvalue("xmm0", Some("v4_float"), Some(2)).unwrap(),
            "$xmm0.v4_float[2]"
        );
        assert!(register_lvalue("rax; shell", None, None).is_err());
        assert!(register_lvalue("xmm0", Some("x]"), None).is_err());
        assert!(check_value("0x10").is_ok());
        assert!(check_value("1\nshell calc").is_err());
        assert!(check_value(" ").is_err());
    }

    #[test]
    fn addresses_locations_watchpoints() {
        assert_eq!(address("0x7ff6832817a4").unwrap(), 0x7ff6_8328_17a4);
        assert_eq!(address("4096").unwrap(), 4096);
        assert!(address("main").is_err());
        assert_eq!(
            explicit_location(r"C:\a b\src\sum.asm", 30).unwrap(),
            r#"-source "C:/a b/src/sum.asm" -line 30"#
        );
        assert!(explicit_location("a\"b", 1).is_err());
        assert_eq!(
            watchpoint_number("Hardware watchpoint 3: counter\n"),
            Some(3)
        );
        assert_eq!(
            watchpoint_number("Hardware read watchpoint 12: x"),
            Some(12)
        );
        assert_eq!(watchpoint_number("Watchpoint 4: y"), Some(4));
        assert_eq!(
            watchpoint_number("No symbol \"z\" in current context."),
            None
        );
    }
}
