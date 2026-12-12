use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use tauri::{Manager, State};

#[derive(Default)]
struct Session {
    input: Option<ChildStdin>,
    status: String,
    message: String,
    models: Vec<String>,
    activity: Vec<Value>,
    draining: bool,
    earnings: f64,
}

type Shared = Arc<Mutex<Session>>;

fn start(shared: &Shared, command: Value) -> Result<(), String> {
    let mut session = shared.lock().unwrap();
    if session.input.is_some() {
        return Err("A process is already active.".into());
    }
    let helper = std::env::current_exe().map_err(|e| e.to_string())?
        .with_file_name("spareloom-worker");
    let mut child = Command::new(helper).stdin(Stdio::piped()).stdout(Stdio::piped())
        .stderr(Stdio::null()).spawn().map_err(|_| "Could not start the bundled worker.")?;
    let mut input = child.stdin.take().unwrap();
    if writeln!(input, "{}", command).is_err() {
        let _ = child.kill();
        let _ = child.wait();
        return Err("Could not initialize the worker.".into());
    }
    session.input = Some(input);
    session.status = "connecting".into();
    session.draining = false;
    session.message.clear();
    if command["action"] == "connect" { session.activity.clear(); session.earnings = 0.0; }
    let shared = Arc::clone(shared);
    thread::spawn(move || {
        let output = child.stdout.take().unwrap();
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(data) = serde_json::from_str::<Value>(&line) else { continue };
            let Some(status) = data["state"].as_str() else { continue };
            let mut session = shared.lock().unwrap();
            if let Some(total) = data["earnings"].as_f64() { session.earnings = total; }
            match status {
                "models" => {
                    session.models = serde_json::from_value(data["models"].clone()).unwrap_or_default();
                }
                "error" => {
                    session.message = data["message"].as_str().unwrap_or("Worker error.").into();
                }
                "completed" | "failed" => {
                    session.earnings += data["earned"].as_f64().unwrap_or(0.0);
                    session.activity.insert(0, data.clone());
                    session.activity.truncate(8);
                }
                _ => {}
            }
            session.status = match status {
                "completed" | "failed" => "ready",
                "first_text" => "generating",
                other => other,
            }.into();
        }
        let success = child.wait().map(|s| s.success()).unwrap_or(false);
        let mut session = shared.lock().unwrap();
        if !success && session.message.is_empty() {
            session.message = "The worker stopped unexpectedly.".into();
        }
        session.status = "offline".into();
        session.input = None;
        session.draining = false;
    });
    Ok(())
}

#[tauri::command]
fn detect(state: State<Shared>) -> Result<(), String> {
    start(&state, json!({"action":"models"}))
}
#[tauri::command]
fn connect(state: State<Shared>, email: String, password: String, model: String) -> Result<(), String> {
    start(&state, json!({"action":"connect","email":email,"password":password,"model":model}))
}
#[tauri::command]
fn disconnect(state: State<Shared>) -> Result<(), String> {
    let mut s = state.lock().unwrap();
    if let Some(input) = &mut s.input {
        writeln!(input, "drain").map_err(|_| "Worker is closing.")?;
        s.draining = true;
    }
    Ok(())
}
#[tauri::command]
fn snapshot(state: State<Shared>) -> Value {
    let s = state.lock().unwrap();
    json!({"status":s.status,"busy":s.input.is_some(),"draining":s.draining,
        "earnings":s.earnings,"message":s.message,"models":s.models,"activity":s.activity})
}

fn main() {
    tauri::Builder::default()
        .manage(Shared::default())
        .invoke_handler(tauri::generate_handler![detect, connect, disconnect, snapshot])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<Shared>();
                let mut session = state.lock().unwrap();
                if session.input.is_some() {
                    api.prevent_close();
                    session.message = "Go offline before closing the operator.".into();
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Could not start Spareloom Operator");
}
