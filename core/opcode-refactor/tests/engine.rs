//! Supervision of the refactoring engine, against a stand-in process that
//! speaks the same protocol (`fake/main.rs`).

use std::path::PathBuf;
use std::time::{Duration, Instant};

use opcode_refactor::engine::{Engine, EngineConfig, EngineError};
use serde_json::json;

fn config() -> EngineConfig {
    let mut c = EngineConfig::new(PathBuf::from(env!("CARGO_BIN_EXE_refactord-fake")));
    c.backoff = vec![Duration::from_millis(100), Duration::from_millis(200)];
    c.window = Duration::from_secs(30);
    c.max_exits = 3;
    c.expected_major = 22;
    c.init_timeout = Duration::from_secs(10);
    c
}

#[tokio::test]
async fn survives_being_killed_mid_request() {
    let engine = std::sync::Arc::new(Engine::new(config()));
    assert_eq!(
        engine
            .request("debug/sleep", json!({"ms": 0}))
            .await
            .unwrap()["slept"],
        0
    );
    assert_eq!(engine.status().llvm_version.as_deref(), Some("22.1.4"));

    let e = engine.clone();
    let long = tokio::spawn(async move { e.request("debug/sleep", json!({"ms": 20_000})).await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    engine.kill().await;
    let r = tokio::time::timeout(Duration::from_secs(5), long)
        .await
        .expect("answered")
        .unwrap();
    assert_eq!(r, Err(EngineError::Stopped));
    assert!(!engine.status().running);

    // The next request starts a new process (after the first backoff).
    let t = Instant::now();
    let r = engine
        .request(
            "document/check",
            json!({"overlays": [{"path": "a.cpp", "text": ""}]}),
        )
        .await;
    assert_eq!(r.unwrap()["overlays"], json!(["a.cpp"]));
    assert!(
        t.elapsed() >= Duration::from_millis(90),
        "restart waited for the backoff"
    );
    assert_eq!(engine.status().starts, 2);
    engine.shutdown().await;
}

#[tokio::test]
async fn stops_restarting_after_repeated_crashes_until_restarted() {
    let engine = Engine::new(config());
    for _ in 0..3 {
        assert_eq!(
            engine.request("debug/crash", json!({})).await,
            Err(EngineError::Stopped)
        );
    }
    assert_eq!(
        engine.request("debug/sleep", json!({"ms": 0})).await,
        Err(EngineError::Disabled)
    );
    assert!(engine.status().disabled);
    assert!(
        engine
            .stderr_tail()
            .iter()
            .any(|l| l.contains("crashing on request"))
    );

    engine.restart().await;
    assert!(
        engine
            .request("debug/sleep", json!({"ms": 0}))
            .await
            .is_ok()
    );
    engine.shutdown().await;
}

#[tokio::test]
async fn rejects_another_llvm_version_and_reports_errors() {
    let mut c = config();
    c.spec
        .env
        .push(("FAKE_LLVM_VERSION".into(), "21.1.0".into()));
    let engine = Engine::new(c);
    assert_eq!(
        engine.request("debug/sleep", json!({})).await,
        Err(EngineError::Version {
            found: "21.1.0".into(),
            expected: 22
        })
    );

    let engine = Engine::new(config());
    assert!(matches!(
        engine.request("no/such", json!({})).await,
        Err(EngineError::Rpc {
            rpc_code: -32601,
            ..
        })
    ));
    let mut c = config();
    c.spec.command = PathBuf::from(r"C:\does\not\exist\refactord.exe");
    assert!(matches!(
        Engine::new(c).request("x", json!({})).await,
        Err(EngineError::Unavailable { .. })
    ));
    engine.shutdown().await;
}

#[tokio::test]
async fn a_dropped_request_is_cancelled_and_the_engine_keeps_working() {
    let engine = Engine::new(config());
    let r = tokio::time::timeout(
        Duration::from_millis(200),
        engine.request("debug/sleep", json!({"ms": 600})),
    )
    .await;
    assert!(r.is_err(), "timed out");
    // The fake works sequentially: this answer comes after the sleep ends.
    let r = engine
        .request("debug/sleep", json!({"ms": 1}))
        .await
        .unwrap();
    assert_eq!(r["slept"], 1);
    assert_eq!(engine.status().starts, 1);
    engine.shutdown().await;
}

#[tokio::test]
async fn an_unreadable_reply_stops_the_engine_instead_of_hanging() {
    let engine = Engine::new(config());
    let r = tokio::time::timeout(
        Duration::from_secs(5),
        engine.request("debug/garbage", json!({})),
    )
    .await
    .expect("the request must not hang");
    assert_eq!(r, Err(EngineError::Stopped));
    assert!(
        engine
            .stderr_tail()
            .iter()
            .any(|l| l.contains("protocol error")),
        "{:?}",
        engine.stderr_tail()
    );
    let r = engine
        .request("debug/sleep", json!({"ms": 1}))
        .await
        .unwrap();
    assert_eq!(r["slept"], 1);
    assert_eq!(engine.status().starts, 2);
    engine.shutdown().await;
}
