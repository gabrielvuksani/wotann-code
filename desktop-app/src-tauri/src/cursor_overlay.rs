//! Agent cursor overlay — a transparent always-on-top window showing where
//! the agent is about to click.
//!
//! The overlay is a tiny Tauri webview window that:
//! - Is transparent and native click-through
//! - Stays always-on-top without taking focus
//! - Is hidden from the taskbar/dock
//! - Moves to the agent's target position before each action
//! - Renders a small cursor indicator (defined in cursor-overlay.html)

use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

/// The window label used for the agent cursor overlay.
const OVERLAY_LABEL: &str = "agent-cursor";

/// Size of the cursor overlay window (pixels).
const OVERLAY_WIDTH: f64 = 96.0;
const OVERLAY_HEIGHT: f64 = 64.0;

/// Offset so the cursor tip aligns with the target coordinate.
/// The cursor image is centered in the window, so offset by half.
const CURSOR_OFFSET_X: f64 = OVERLAY_WIDTH / 2.0;
const CURSOR_OFFSET_Y: f64 = OVERLAY_HEIGHT / 2.0;

/// Create the agent cursor overlay window.
///
/// The window starts hidden. Call `move_cursor` to show it at a position.
/// If the window already exists, this is a no-op.
pub fn create_overlay(app: &AppHandle) -> Result<(), String> {
    // If the window already exists, don't create a duplicate
    if app.get_webview_window(OVERLAY_LABEL).is_some() {
        return Ok(());
    }

    let window = WebviewWindowBuilder::new(
        app,
        OVERLAY_LABEL,
        WebviewUrl::App("cursor-overlay.html".into()),
    )
    .title("")
    .inner_size(OVERLAY_WIDTH, OVERLAY_HEIGHT)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .focused(false)
    .focusable(false)
    .skip_taskbar(true)
    .shadow(false)
    .visible(false)
    .build()
    .map_err(|e| format!("Failed to create cursor overlay window: {}", e))?;
    configure_overlay_window(&window)?;

    Ok(())
}

fn configure_overlay_window(window: &tauri::WebviewWindow) -> Result<(), String> {
    window
        .set_ignore_cursor_events(true)
        .map_err(|e| format!("Failed to make cursor overlay click-through: {}", e))?;
    window
        .set_always_on_top(true)
        .map_err(|e| format!("Failed to keep cursor overlay above other windows: {}", e))?;
    window
        .set_focusable(false)
        .map_err(|e| format!("Failed to keep cursor overlay non-focusable: {}", e))?;
    Ok(())
}

/// Move the agent cursor overlay to a screen position.
///
/// Shows the overlay if it is currently hidden.
/// The cursor tip is centered on (x, y) by applying the offset.
pub fn move_cursor(app: &AppHandle, x: f64, y: f64) -> Result<(), String> {
    let window = app
        .get_webview_window(OVERLAY_LABEL)
        .ok_or_else(|| "Agent cursor overlay not created. Call show_agent_cursor first.".to_string())?;

    let position = tauri::Position::Logical(tauri::LogicalPosition::new(
        x - CURSOR_OFFSET_X,
        y - CURSOR_OFFSET_Y,
    ));

    window
        .set_position(position)
        .map_err(|e| format!("Failed to move cursor overlay: {}", e))?;

    // Show the window if it's not visible yet
    let is_visible = window.is_visible().unwrap_or(false);
    if !is_visible {
        window
            .show()
            .map_err(|e| format!("Failed to show cursor overlay: {}", e))?;
    }

    Ok(())
}

/// Hide the agent cursor overlay without destroying it.
pub fn hide_cursor(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        window
            .hide()
            .map_err(|e| format!("Failed to hide cursor overlay: {}", e))?;
    }
    Ok(())
}

/// Destroy the agent cursor overlay window entirely.
/// Call this when Computer Use mode is deactivated.
pub fn destroy_overlay(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        window
            .destroy()
            .map_err(|e| format!("Failed to destroy cursor overlay: {}", e))?;
    }
    Ok(())
}

// ── Tauri Commands ─────────────���────────────────────────────

/// Create and show the agent cursor overlay window.
#[tauri::command]
pub fn show_agent_cursor(app: AppHandle) -> Result<(), String> {
    create_overlay(&app)
}

/// Move the agent cursor overlay to a screen position.
#[tauri::command]
pub fn move_agent_cursor(app: AppHandle, x: f64, y: f64) -> Result<(), String> {
    move_cursor(&app, x, y)
}

/// Hide the agent cursor overlay.
#[tauri::command]
pub fn hide_agent_cursor(app: AppHandle) -> Result<(), String> {
    hide_cursor(&app)
}

/// Destroy the agent cursor overlay entirely.
#[tauri::command]
pub fn destroy_agent_cursor(app: AppHandle) -> Result<(), String> {
    destroy_overlay(&app)
}

/// Round 20 — set the cursor's visual action state (move / click /
/// scroll). Emits `cursor-action` to the overlay window which colors
/// the ring + dot accordingly and (for click) fires a brief flash
/// animation. The emit is best-effort: if the overlay window doesn't
/// exist (yet), the call is a silent no-op so callers can spam this
/// without coordinating lifecycle.
pub fn set_action(app: &AppHandle, action: &str) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_LABEL) {
        // Restrict to known values so a typo doesn't silently grab
        // the default. The overlay HTML's CSS only matches
        // `data-action="click|scroll"`; everything else falls back
        // to the move/purple default.
        let normalized = match action {
            "click" | "scroll" | "move" => action,
            _ => "move",
        };
        window
            .emit("cursor-action", normalized)
            .map_err(|e| format!("Failed to emit cursor-action: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
pub fn set_agent_cursor_action(app: AppHandle, action: String) -> Result<(), String> {
    set_action(&app, &action)
}
