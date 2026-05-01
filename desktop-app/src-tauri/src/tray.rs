// WOTANN Desktop — System tray with live cost display and quick actions

use crate::ipc_client;
use std::sync::{Arc, Mutex};

use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager,
};

/// Set up the system tray with menu items.
/// Must be called AFTER the app window is ready (deferred from setup).
pub fn setup_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let show_item = MenuItem::with_id(app, "show", "Show WOTANN", true, None::<&str>)?;
    let new_chat_item = MenuItem::with_id(app, "new_chat", "New Chat", true, None::<&str>)?;
    let cost_label = format!("Today: {}", get_today_cost());
    let cost_item = MenuItem::with_id(app, "cost", &cost_label, false, None::<&str>)?;
    // Round 21 — live "active agents" badge in the tray. Pairs with
    // the existing cost ticker so the user sees BOTH numbers without
    // opening the app: how much they've spent today + how many tasks
    // are running right now.
    let agents_label = format!("Active agents: {}", get_active_agent_count());
    let agents_item = MenuItem::with_id(app, "agents", &agents_label, false, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit WOTANN", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[&show_item, &new_chat_item, &cost_item, &agents_item, &quit_item],
    )?;
    // Cache the menu items so the periodic refresher can mutate
    // their text without rebuilding the entire menu (Tauri 2's
    // MenuItem::set_text is the cheapest update path).
    let cost_handle = Arc::new(Mutex::new(cost_item.clone()));
    let agents_handle = Arc::new(Mutex::new(agents_item.clone()));

    // Embed the 32x32 icon PNG at compile time
    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))?;

    let _tray = TrayIconBuilder::new()
        .icon(icon)
        .menu(&menu)
        .tooltip("WOTANN — AI Agent Harness")
        .on_menu_event(move |app, event| match event.id.as_ref() {
            "show" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _: Result<(), _> = window.show();
                    let _: Result<(), _> = window.set_focus();
                }
            }
            "new_chat" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _: Result<(), _> = window.show();
                    let _: Result<(), _> = window.set_focus();
                    let _ = window.emit("tray-new-chat", ());
                }
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    // Start periodic refresh — both cost AND active-agent-count.
    start_refresh_timer(app.clone(), cost_handle, agents_handle);

    Ok(())
}

/// Round 21 — count active background agents via `agents.hierarchy`
/// (returns the full tree; we take its length). Falls back to 0 on
/// any failure path so the tray never shows a stale count.
fn get_active_agent_count() -> usize {
    let Ok(client) = ipc_client::try_kairos() else {
        return 0;
    };
    let Ok(result) = client.call("agents.hierarchy", serde_json::json!({})) else {
        return 0;
    };
    result.as_array().map(|a| a.len()).unwrap_or(0)
}

/// Fetch today's cost from KAIROS daemon, or return $0.00 if unavailable
fn get_today_cost() -> String {
    if let Ok(client) = ipc_client::try_kairos() {
        if let Ok(result) = client.call("cost.current", serde_json::json!({})) {
            let cost = result
                .get("dailyCost")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            return format_cost(cost);
        }
    }
    "$0.00".to_string()
}

fn format_cost(cost: f64) -> String {
    if cost < 0.01 {
        format!("${:.4}", cost)
    } else {
        format!("${:.2}", cost)
    }
}

/// Start a background timer that refreshes the tray every 60 seconds.
/// Updates BOTH the cost label and the active-agent-count label
/// in-place via MenuItem::set_text so the user sees current values
/// without opening the app. Also emits "tray-cost-update" /
/// "tray-agents-update" so any in-app cost/agent indicators stay
/// in sync without a second polling loop.
fn start_refresh_timer(
    app_handle: AppHandle,
    cost_handle: Arc<Mutex<MenuItem<tauri::Wry>>>,
    agents_handle: Arc<Mutex<MenuItem<tauri::Wry>>>,
) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            let cost = get_today_cost();
            let active = get_active_agent_count();
            // Update tray menu items in-place. Lock ↔ set_text ↔ unlock
            // each — no shared lock duration.
            if let Ok(item) = cost_handle.lock() {
                let _ = item.set_text(format!("Today: {}", cost));
            }
            if let Ok(item) = agents_handle.lock() {
                let _ = item.set_text(format!("Active agents: {}", active));
            }
            // Emit to frontend for any in-app indicators.
            let _ = app_handle.emit("tray-cost-update", &cost);
            let _ = app_handle.emit("tray-agents-update", active);
        }
    });
}
