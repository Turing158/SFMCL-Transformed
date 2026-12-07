use serde_json::Value;
use std::sync::Mutex;
use tauri::{Emitter, Manager};

#[derive(Clone)]
pub struct SavedWindow {
    pub ui: Value,
    size: tauri::PhysicalSize<u32>,
    position: Option<tauri::PhysicalPosition<i32>>,
    maximized: bool,
}

#[derive(Default)]
pub struct WindowSession(Mutex<SessionState>);

#[derive(Default)]
struct SessionState {
    revision: u32,
    pending: Option<u32>,
    saved: Option<SavedWindow>,
    destroying: bool,
    rebuilding: bool,
    restore_requested: bool,
    resuspend: Option<String>,
    quit_event: Option<Value>,
}

impl SessionState {
    fn begin(&mut self, launch_id: &str) -> Option<u32> {
        if self.rebuilding {
            self.resuspend = Some(launch_id.into());
            return None;
        }
        if self.pending.is_some() || self.saved.is_some() || self.rebuilding {
            return None;
        }
        self.revision = self.revision.wrapping_add(1);
        self.pending = Some(self.revision);
        self.restore_requested = false;
        Some(self.revision)
    }

    fn accept(&mut self, id: u32) -> bool {
        if self.pending != Some(id) {
            return false;
        }
        self.pending = None;
        true
    }

    fn needs_tray_host(&self, revision: u32) -> bool {
        self.revision == revision
            && !self.restore_requested
            && !self.rebuilding
            && (self.pending == Some(revision) || self.saved.is_some())
    }

    fn finish_destroying(&mut self) -> bool {
        std::mem::take(&mut self.destroying) && self.restore_requested && self.saved.is_some()
    }

    fn reset_failed_rebuild(&mut self) {
        self.rebuilding = false;
        self.restore_requested = false;
    }
}

pub fn suspend(app: &tauri::AppHandle, launch_id: &str) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Ok(());
    };
    let id = {
        let state = app.state::<WindowSession>();
        let mut state = state.0.lock().unwrap_or_else(|e| e.into_inner());
        state.begin(launch_id)
    };
    let Some(id) = id else { return Ok(()) };
    // Acknowledge only after the launch fill reaches 100% and drafts are safe.
    let launch_id = serde_json::to_string(launch_id)?;
    let progress_timeout_ms = if cfg!(target_os = "linux") {
        30_000
    } else {
        12_000
    };
    if let Err(error) = window.eval(format!(
        "window.__SFMCL_T_SUSPEND__({id}, {launch_id}, {progress_timeout_ms});"
    )) {
        abort(app, id);
        return Err(error);
    }
    let app = app.clone();
    #[cfg(target_os = "linux")]
    watch_tray_host(app.clone(), id);
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(
            progress_timeout_ms + 3_000,
        ))
        .await;
        if abort(&app, id) {
            eprintln!("Cannot suspend launcher: saving the interface timed out");
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.emit("sfmcl-t-session-error", "保存界面超时，已保留窗口。");
            }
        }
    });
    Ok(())
}

// A GNOME extension can disappear after the launcher has released its WebView.
#[cfg(target_os = "linux")]
fn watch_tray_host(app: tauri::AppHandle, revision: u32) {
    tauri::async_runtime::spawn(async move {
        let mut failures = 0;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            let needs_host = {
                let session = app.state::<WindowSession>();
                let state = session.0.lock().unwrap_or_else(|e| e.into_inner());
                state.needs_tray_host(revision)
            };
            if !needs_host {
                break;
            }
            let status = tauri::async_runtime::spawn_blocking(|| {
                // Monitoring runs off the UI thread. Allow a busy compositor
                // to reply without applying the startup capability deadline.
                crate::launch_window::tray_host_status(std::time::Duration::from_secs(3))
            })
            .await
            .map_err(|error| format!("Tray monitor task failed: {error}"))
            .and_then(|status| status.map_err(|error| error.to_string()));
            if let Err(error) = &status {
                eprintln!("Tray host check {} failed: {error}", failures + 1);
            }
            if tray_host_lost(status.map_err(|_| ()), &mut failures) {
                if let Err(error) = crate::launch_window::show_for_session(&app, Some(revision)) {
                    eprintln!("Cannot restore launcher after tray host exit: {error}");
                }
                // The restore request owns the rest of this suspension's lifecycle.
                break;
            }
        }
    });
}

#[cfg(any(target_os = "linux", test))]
fn tray_host_lost(status: Result<bool, ()>, failures: &mut u8) -> bool {
    match status {
        Ok(registered) => {
            *failures = 0;
            !registered
        }
        Err(()) => {
            // A busy Shell can miss one D-Bus deadline while starting a game.
            // Retry transient failures, but recover if the host stays unreachable.
            *failures = failures.saturating_add(1);
            *failures >= 3
        }
    }
}

fn abort(app: &tauri::AppHandle, id: u32) -> bool {
    app.state::<WindowSession>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .accept(id)
}

#[tauri::command]
pub async fn suspend_launcher_window(
    window: tauri::WebviewWindow,
    id: u32,
    snapshot: Option<Value>,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err("此窗口不能操作启动器".into());
    }
    let app = window.app_handle().clone();
    let Some(ui) = snapshot else {
        abort(&app, id);
        return Ok(false);
    };
    let saved = SavedWindow {
        ui,
        size: window.inner_size().map_err(|e| e.to_string())?,
        position: window.outer_position().ok(),
        maximized: window.is_maximized().map_err(|e| e.to_string())?,
    };
    {
        let state = app.state::<WindowSession>();
        let mut state = state.0.lock().unwrap_or_else(|e| e.into_inner());
        if !state.accept(id) {
            return Ok(false);
        }
        state.saved = Some(saved);
    }
    if let Err(error) = crate::window_motion::request(&window, crate::window_motion::Action::Hide) {
        app.state::<WindowSession>()
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .saved = None;
        return Err(error.to_string());
    }
    Ok(true)
}

// The existing window transition calls this only after its exit animation.
pub fn hide(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle();
    {
        let state = app.state::<WindowSession>();
        let mut state = state.0.lock().unwrap_or_else(|e| e.into_inner());
        if state.saved.is_none() || state.rebuilding {
            return window.hide();
        }
        state.destroying = true;
    }
    let result = window.hide().and_then(|_| {
        crate::window_frame::set_visible(&window, false)?;
        window.destroy()
    });
    if let Err(error) = result {
        let state = app.state::<WindowSession>();
        let mut state = state.0.lock().unwrap_or_else(|e| e.into_inner());
        state.saved = None;
        state.destroying = false;
        return Err(error);
    }
    Ok(())
}

/// Returns None for a stale tray notification, or true if rebuilding handles the show.
pub fn show(app: &tauri::AppHandle, tray_revision: Option<u32>) -> tauri::Result<Option<bool>> {
    let saved = {
        let state = app.state::<WindowSession>();
        let mut state = state.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(revision) = tray_revision {
            if !state.needs_tray_host(revision) {
                return Ok(None);
            }
            eprintln!("Restoring launcher after tray host loss");
        }
        // A manual restore or an early game exit cancels an unacknowledged save.
        state.pending = None;
        state.resuspend = None;
        if state.saved.is_none() {
            return Ok(Some(false));
        }
        // A restore during the exit animation keeps this WebView and reverses it.
        if !state.destroying && !state.rebuilding && app.get_webview_window("main").is_some() {
            state.saved = None;
            return Ok(Some(false));
        }
        state.restore_requested = true;
        if state.destroying || state.rebuilding {
            return Ok(Some(true));
        }
        state.rebuilding = true;
        state.saved.clone().unwrap()
    };
    let handle = app.clone();
    let result = app.run_on_main_thread(move || {
        if let Err(error) = crate::create_main_window(&handle, Some(&saved)) {
            handle
                .state::<WindowSession>()
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .reset_failed_rebuild();
            eprintln!("Cannot rebuild launcher window: {error}");
        }
    });
    if let Err(error) = result {
        app.state::<WindowSession>()
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .reset_failed_rebuild();
        return Err(error);
    }
    Ok(Some(true))
}

pub fn destroyed(app: &tauri::AppHandle) {
    let restore = {
        let state = app.state::<WindowSession>();
        let mut state = state.0.lock().unwrap_or_else(|e| e.into_inner());
        state.finish_destroying()
    };
    if restore {
        if let Err(error) = show(app, None) {
            eprintln!("Cannot restore launcher: {error}");
        }
    }
}

pub fn restoring(app: &tauri::AppHandle) -> bool {
    app.state::<WindowSession>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .rebuilding
}

pub fn restore_geometry(window: &tauri::WebviewWindow) {
    let saved = window
        .state::<WindowSession>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .saved
        .clone();
    if let Some(saved) = saved {
        if let Err(error) = window.set_size(saved.size) {
            eprintln!("Cannot restore launcher size: {error}");
        }
        if let Some(position) = saved.position {
            // A monitor may have been unplugged while the WebView was suspended.
            let visible = window.available_monitors().is_ok_and(|monitors| {
                monitors
                    .iter()
                    .any(|m| overlaps_monitor(position, saved.size, *m.position(), *m.size()))
            });
            if visible {
                let _ = window.set_position(position);
            }
        }
        if saved.maximized {
            if let Err(error) = window.maximize() {
                eprintln!("Cannot restore maximized state: {error}");
            }
        }
    }
}

fn overlaps_monitor(
    origin: tauri::PhysicalPosition<i32>,
    size: tauri::PhysicalSize<u32>,
    monitor: tauri::PhysicalPosition<i32>,
    screen: tauri::PhysicalSize<u32>,
) -> bool {
    let (x, y) = (i64::from(origin.x), i64::from(origin.y));
    let (left, top) = (i64::from(monitor.x), i64::from(monitor.y));
    x < left + i64::from(screen.width)
        && x + i64::from(size.width) > left
        && y < top + i64::from(screen.height)
        && y + i64::from(size.height) > top
}

pub fn restored(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    let (event, resuspend) = {
        let state = window.state::<WindowSession>();
        let mut state = state.0.lock().unwrap_or_else(|e| e.into_inner());
        state.saved = None;
        state.rebuilding = false;
        state.restore_requested = false;
        let resuspend = state.resuspend.take();
        (state.quit_event.take(), resuspend)
    };
    if let Some(launch_id) = resuspend {
        suspend(window.app_handle(), &launch_id)?;
    } else {
        if let Some(tray) = window.app_handle().tray_by_id("launcher") {
            tray.set_visible(false)?;
        }
        window.set_focus()?;
    }
    if let Some(event) = event {
        window.emit("sfmcl-t-quit", event)?;
    }
    Ok(())
}

pub fn queue_quit(app: &tauri::AppHandle, event: Value) -> bool {
    let state = app.state::<WindowSession>();
    let mut state = state.0.lock().unwrap_or_else(|e| e.into_inner());
    if state.saved.is_none() {
        return false;
    }
    state.quit_event = Some(event);
    true
}

pub fn keep_alive(app: &tauri::AppHandle) -> bool {
    app.state::<WindowSession>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .saved
        .is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transient_tray_query_failures_do_not_cancel_suspension() {
        let mut failures = 0;
        assert!(!tray_host_lost(Err(()), &mut failures));
        assert!(!tray_host_lost(Err(()), &mut failures));
        assert!(!tray_host_lost(Ok(true), &mut failures));
        assert!(!tray_host_lost(Err(()), &mut failures));
        assert_eq!(failures, 1);
    }

    #[test]
    fn unreachable_tray_eventually_restores_the_window() {
        let mut failures = 0;
        for attempt in 1..=3 {
            assert_eq!(tray_host_lost(Err(()), &mut failures), attempt == 3);
        }
    }

    #[test]
    fn explicitly_unregistered_tray_restores_without_retries() {
        let mut failures = 0;
        assert!(tray_host_lost(Ok(false), &mut failures));
        assert_eq!(failures, 0);
    }

    #[test]
    fn tray_monitor_ignores_pending_restore_and_newer_suspension() {
        let mut state = SessionState::default();
        let first = state.begin("first-game").unwrap();
        assert!(state.needs_tray_host(first));
        state.restore_requested = true;
        assert!(!state.needs_tray_host(first));
        state.accept(first);
        state.reset_failed_rebuild();
        let second = state.begin("second-game").unwrap();
        assert!(!state.needs_tray_host(first));
        assert!(state.needs_tray_host(second));
    }

    #[test]
    fn duplicate_destroy_notifications_do_not_schedule_another_rebuild() {
        let mut state = SessionState {
            saved: Some(SavedWindow {
                ui: Value::Null,
                size: tauri::PhysicalSize::new(864, 591),
                position: None,
                maximized: false,
            }),
            destroying: true,
            restore_requested: true,
            ..Default::default()
        };
        assert!(state.finish_destroying());
        assert!(!state.finish_destroying());
        state.rebuilding = true;
        state.reset_failed_rebuild();
        assert!(!state.rebuilding);
        assert!(!state.restore_requested);
        assert!(state.saved.is_some());
    }

    #[test]
    fn only_restores_coordinates_on_a_connected_monitor() {
        let size = tauri::PhysicalSize::new(850, 640);
        let screen = tauri::PhysicalSize::new(1920, 1080);
        let left = tauri::PhysicalPosition::new(-1920, 0);
        for (x, y, visible) in [
            (-1900, 20, true),
            (-2000, -10, true),
            (0, 0, false),
            (-200, 1080, false),
        ] {
            assert_eq!(
                overlaps_monitor(tauri::PhysicalPosition::new(x, y), size, left, screen),
                visible
            );
        }
    }

    #[test]
    fn duplicate_suspends_and_stale_acknowledgements_are_ignored() {
        let mut state = SessionState::default();
        let first = state.begin("first-game").unwrap();
        assert_eq!(state.begin("first-game"), None);
        state.pending = None; // restore before the frontend finishes saving
        let second = state.begin("second-game").unwrap();
        assert!(!state.accept(first));
        assert!(state.accept(second));
        assert!(!state.accept(second));
    }

    #[test]
    fn a_game_start_during_rebuild_waits_until_the_new_interface_is_ready() {
        let mut state = SessionState {
            rebuilding: true,
            ..Default::default()
        };
        assert_eq!(state.begin("game"), None);
        assert_eq!(state.resuspend.as_deref(), Some("game"));
        state.rebuilding = false;
        assert!(state.begin("game").is_some());
    }
}
