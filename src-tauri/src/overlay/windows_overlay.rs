use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::WebviewWindow;
use windows_sys::Win32::Foundation::POINT;
use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

use super::{OverlayBackend, OverlayCapabilities, ScreenRect};

#[derive(Default)]
struct SharedHitState {
    click_through_enabled: bool,
    regions: Vec<ScreenRect>,
    poller_started: bool,
}

/// Windows transparent overlay backend using frameless topmost WebView2 window
/// and cursor-position hit-testing to toggle `WS_EX_TRANSPARENT` dynamically.
pub struct WindowsOverlayBackend {
    shared: Arc<Mutex<SharedHitState>>,
}

impl WindowsOverlayBackend {
    pub fn new() -> Self {
        Self {
            shared: Arc::new(Mutex::new(SharedHitState {
                click_through_enabled: true,
                regions: Vec::new(),
                poller_started: false,
            })),
        }
    }

    fn ensure_poller_started(&self, window: &WebviewWindow) {
        let mut guard = match self.shared.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if guard.poller_started {
            return;
        }
        guard.poller_started = true;
        drop(guard);

        let shared = Arc::clone(&self.shared);
        let win = window.clone();

        std::thread::spawn(move || {
            let mut last_ignored: Option<bool> = None;

            loop {
                std::thread::sleep(Duration::from_millis(16));

                let (enabled, regions) = {
                    let Ok(guard) = shared.lock() else {
                        break;
                    };
                    (guard.click_through_enabled, guard.regions.clone())
                };

                if !enabled {
                    if last_ignored != Some(false) {
                        let _ = win.set_ignore_cursor_events(false);
                        last_ignored = Some(false);
                    }
                    continue;
                }

                let mut pt = POINT { x: 0, y: 0 };
                let ok = unsafe { GetCursorPos(&mut pt) } != 0;
                if !ok {
                    continue;
                }

                let Ok(win_pos) = win.inner_position() else {
                    continue;
                };
                let scale = win.scale_factor().unwrap_or(1.0);
                let lx = (pt.x - win_pos.x) as f64 / scale;
                let ly = (pt.y - win_pos.y) as f64 / scale;

                let inside_any = regions.iter().any(|r| {
                    r.width > 0.0
                        && r.height > 0.0
                        && lx >= r.x
                        && lx <= r.x + r.width
                        && ly >= r.y
                        && ly <= r.y + r.height
                });

                let should_ignore = !inside_any;
                if last_ignored != Some(should_ignore) {
                    let _ = win.set_ignore_cursor_events(should_ignore);
                    last_ignored = Some(should_ignore);
                }
            }
        });
    }
}

impl OverlayBackend for WindowsOverlayBackend {
    fn capabilities(&self) -> OverlayCapabilities {
        OverlayCapabilities {
            backend: "windows-layered-overlay".to_string(),
            os: "windows".to_string(),
            supports_layer_shell: false,
            supports_click_through: true,
            supports_always_on_top: true,
            is_wayland: false,
        }
    }

    fn init_window(&self, window: &WebviewWindow) -> Result<(), String> {
        let _ = window.set_decorations(false);
        let _ = window.set_always_on_top(true);
        let _ = window.set_skip_taskbar(true);
        if let Ok(Some(monitor)) = window.current_monitor() {
            let pos = monitor.position();
            let size = monitor.size();
            let _ = window.set_position(*pos);
            let _ = window.set_size(*size);
        }
        self.ensure_poller_started(window);
        Ok(())
    }

    fn apply_interactive_regions(
        &self,
        window: &WebviewWindow,
        regions: &[ScreenRect],
        click_through_enabled: bool,
    ) -> Result<(), String> {
        self.ensure_poller_started(window);
        if let Ok(mut guard) = self.shared.lock() {
            guard.regions = regions.to_vec();
            guard.click_through_enabled = click_through_enabled;
        }
        if !click_through_enabled {
            let _ = window.set_ignore_cursor_events(false);
        }
        Ok(())
    }

    fn set_always_on_top(&self, window: &WebviewWindow, enabled: bool) -> Result<(), String> {
        window
            .set_always_on_top(enabled)
            .map_err(|e| format!("Failed to set always_on_top on Windows: {e}"))
    }
}
