//! `.opx` plugin packages (spec section 11, ADR-013): a zip of the plugin
//! folder with an optional `signature.json`. The signature is Ed25519 over a
//! digest of every file (sorted `path\0sha256\n` lines); a valid signature
//! from a key the user trusts marks the publisher as verified. Unsigned
//! packages install after a warning; a signature that does not verify is
//! refused.

use std::path::{Path, PathBuf};

use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const SIGNATURE_FILE: &str = "signature.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureFile {
    pub algorithm: String,
    pub publisher: String,
    /// Ed25519 public key, hex.
    pub public_key: String,
    /// SHA-256 of the file list, hex.
    pub digest: String,
    /// Ed25519 signature of the digest bytes, hex.
    pub signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "status")]
pub enum SignatureStatus {
    /// Signed by a key in the trusted list.
    Trusted {
        publisher: String,
        key: String,
    },
    /// Valid signature, but nobody vouched for the key.
    Untrusted {
        publisher: String,
        key: String,
    },
    Unsigned,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(s: &str) -> Result<Vec<u8>, String> {
    if !s.len().is_multiple_of(2) {
        return Err("odd hex length".into());
    }
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).map_err(|e| e.to_string()))
        .collect()
}

/// Files of a plugin folder, relative with `/`, sorted; `signature.json` and
/// version-control folders excluded.
pub fn files(dir: &Path) -> Result<Vec<String>, String> {
    fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) -> Result<(), String> {
        for e in std::fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
            let e = e.map_err(|e| e.to_string())?;
            let p = e.path();
            let name = e.file_name().to_string_lossy().into_owned();
            if p.is_dir() {
                if name == ".git" || name == "node_modules" {
                    continue;
                }
                walk(root, &p, out)?;
            } else {
                let rel = p
                    .strip_prefix(root)
                    .map_err(|e| e.to_string())?
                    .to_string_lossy()
                    .replace('\\', "/");
                if rel != SIGNATURE_FILE {
                    out.push(rel);
                }
            }
        }
        Ok(())
    }
    let mut out = vec![];
    walk(dir, dir, &mut out)?;
    out.sort();
    Ok(out)
}

/// The digest a signature covers.
pub fn digest(dir: &Path) -> Result<String, String> {
    let mut list = String::new();
    for f in files(dir)? {
        let bytes = std::fs::read(dir.join(&f)).map_err(|e| format!("{f}: {e}"))?;
        list.push_str(&format!("{f}\0{}\n", hex(&Sha256::digest(&bytes))));
    }
    Ok(hex(&Sha256::digest(list.as_bytes())))
}

pub fn generate_key() -> Result<(String, String), String> {
    let mut seed = [0u8; 32];
    getrandom::fill(&mut seed).map_err(|e| e.to_string())?;
    let key = SigningKey::from_bytes(&seed);
    Ok((hex(&seed), hex(key.verifying_key().as_bytes())))
}

pub fn public_key(secret_hex: &str) -> Result<String, String> {
    let seed: [u8; 32] = unhex(secret_hex.trim())?
        .try_into()
        .map_err(|_| "a signing key is 32 bytes".to_string())?;
    Ok(hex(SigningKey::from_bytes(&seed)
        .verifying_key()
        .as_bytes()))
}

/// Write `signature.json` into the folder.
pub fn sign(dir: &Path, secret_hex: &str, publisher: &str) -> Result<SignatureFile, String> {
    let seed: [u8; 32] = unhex(secret_hex.trim())?
        .try_into()
        .map_err(|_| "a signing key is 32 bytes".to_string())?;
    let key = SigningKey::from_bytes(&seed);
    let d = digest(dir)?;
    let sig = key.sign(d.as_bytes());
    let file = SignatureFile {
        algorithm: "ed25519".into(),
        publisher: publisher.into(),
        public_key: hex(key.verifying_key().as_bytes()),
        digest: d,
        signature: hex(&sig.to_bytes()),
    };
    let text = serde_json::to_string_pretty(&file).map_err(|e| e.to_string())?;
    std::fs::write(dir.join(SIGNATURE_FILE), text).map_err(|e| e.to_string())?;
    Ok(file)
}

/// Check the folder's signature. `trusted` holds hex public keys.
pub fn verify(dir: &Path, trusted: &[String]) -> Result<SignatureStatus, String> {
    let path = dir.join(SIGNATURE_FILE);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(SignatureStatus::Unsigned);
    };
    let s: SignatureFile =
        serde_json::from_str(&text).map_err(|e| format!("signature.json: {e}"))?;
    if s.algorithm != "ed25519" {
        return Err(format!("unsupported signature algorithm {}", s.algorithm));
    }
    let actual = digest(dir)?;
    if actual != s.digest {
        return Err("the files do not match the signature (modified after signing)".into());
    }
    let key_bytes: [u8; 32] = unhex(&s.public_key)?
        .try_into()
        .map_err(|_| "bad public key".to_string())?;
    let key = VerifyingKey::from_bytes(&key_bytes).map_err(|e| e.to_string())?;
    let sig_bytes: [u8; 64] = unhex(&s.signature)?
        .try_into()
        .map_err(|_| "bad signature".to_string())?;
    key.verify(actual.as_bytes(), &Signature::from_bytes(&sig_bytes))
        .map_err(|_| "the signature does not verify".to_string())?;
    let k = s.public_key.to_ascii_lowercase();
    Ok(
        if trusted.iter().any(|t| t.trim().eq_ignore_ascii_case(&k)) {
            SignatureStatus::Trusted {
                publisher: s.publisher,
                key: k,
            }
        } else {
            SignatureStatus::Untrusted {
                publisher: s.publisher,
                key: k,
            }
        },
    )
}

fn tar() -> PathBuf {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    Path::new(&root).join("System32").join("tar.exe")
}

fn run_tar(args: &[&str]) -> Result<(), String> {
    let out = std::process::Command::new(tar())
        .args(args)
        .output()
        .map_err(|e| format!("tar.exe: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "tar.exe failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}

/// Zip a plugin folder into `out` (`.opx`). Windows' bsdtar writes zip.
pub fn pack(dir: &Path, out: &Path) -> Result<(), String> {
    if !dir.join("plugin.json").is_file() {
        return Err(format!("{} has no plugin.json", dir.display()));
    }
    let zip = out.with_extension("zip");
    let _ = std::fs::remove_file(&zip);
    let mut args: Vec<String> = vec![
        "-a".into(),
        "-c".into(),
        "-f".into(),
        zip.display().to_string(),
        "-C".into(),
        dir.display().to_string(),
    ];
    args.extend(files(dir)?);
    if dir.join(SIGNATURE_FILE).is_file() {
        args.push(SIGNATURE_FILE.into());
    }
    let refs: Vec<&str> = args.iter().map(String::as_str).collect();
    run_tar(&refs)?;
    std::fs::rename(&zip, out).map_err(|e| format!("{}: {e}", out.display()))?;
    Ok(())
}

/// Unpack an `.opx` into `dest` (created, must not exist). Entries that
/// would land outside `dest` are refused before extraction.
pub fn unpack(opx: &Path, dest: &Path) -> Result<(), String> {
    let list = std::process::Command::new(tar())
        .args(["-t", "-f"])
        .arg(opx)
        .output()
        .map_err(|e| format!("tar.exe: {e}"))?;
    if !list.status.success() {
        return Err("not a valid .opx (zip) file".into());
    }
    for entry in String::from_utf8_lossy(&list.stdout).lines() {
        let e = entry.replace('\\', "/");
        if e.starts_with('/') || e.contains("../") || e.contains(':') {
            return Err(format!("unsafe path in package: {entry}"));
        }
    }
    std::fs::create_dir_all(dest).map_err(|e| e.to_string())?;
    run_tar(&[
        "-x",
        "-f",
        &opx.display().to_string(),
        "-C",
        &dest.display().to_string(),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plugin(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("opcode-opx-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join("src")).unwrap();
        std::fs::write(
            d.join("plugin.json"),
            r#"{"id":"p","name":"P","version":"1.0.0","engine":"^1.0.0"}"#,
        )
        .unwrap();
        std::fs::write(d.join("src/main.js"), "export function activate() {}\n").unwrap();
        d
    }

    #[test]
    fn sign_verify_and_tamper() {
        let d = plugin("sign");
        assert_eq!(verify(&d, &[]).unwrap(), SignatureStatus::Unsigned);
        let (secret, public) = generate_key().unwrap();
        assert_eq!(public_key(&secret).unwrap(), public);
        sign(&d, &secret, "Tester").unwrap();
        assert!(matches!(
            verify(&d, &[]).unwrap(),
            SignatureStatus::Untrusted { .. }
        ));
        assert!(matches!(
            verify(&d, std::slice::from_ref(&public)).unwrap(),
            SignatureStatus::Trusted { .. }
        ));
        std::fs::write(
            d.join("src/main.js"),
            "export function activate() { evil() }\n",
        )
        .unwrap();
        assert!(
            verify(&d, &[])
                .unwrap_err()
                .contains("modified after signing")
        );
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn pack_and_unpack_round_trip() {
        let d = plugin("pack");
        let (secret, public) = generate_key().unwrap();
        sign(&d, &secret, "Tester").unwrap();
        let out = d.with_extension("opx");
        pack(&d, &out).unwrap();
        let dest = d.with_extension("unpacked");
        let _ = std::fs::remove_dir_all(&dest);
        unpack(&out, &dest).unwrap();
        assert!(dest.join("src/main.js").is_file());
        assert!(matches!(
            verify(&dest, &[public]).unwrap(),
            SignatureStatus::Trusted { .. }
        ));
        for p in [&d, &dest] {
            let _ = std::fs::remove_dir_all(p);
        }
        let _ = std::fs::remove_file(&out);
    }
}
