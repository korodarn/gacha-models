use tauri::WebviewWindow;

use super::{OverlayBackend, OverlayCapabilities, ScreenRect};

/// Generic frameless transparent window fallback for non-layer-shell compositors
/// (e.g. X11, GNOME Wayland without wlr-layer-shell, or macOS).
pub struct FallbackOverlayBackend;

impl OverlayBackend for FallbackOverlayBackend {
    fn capabilities(&self) -> OverlayCapabilities {
        let is_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
        OverlayCapabilities {
            backend: if is_wayland {
                "wayland-frameless-fallback".to_string()
            } else {
                format!("{}-frameless-fallback", std::env::consts::OS)
            },
            os: std::env::consts::OS.to_string(),
            supports_layer_shell: false,
            supports_click_through: false,
            supports_always_on_top: true,
            is_wayland,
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
        Ok(())
    }

    fn apply_interactive_regions(
        &self,
        _window: &WebviewWindow,
        _regions: &[ScreenRect],
        _click_through_enabled: bool,
    ) -> Result<(), String> {
        // Without layer-shell or Win32 hit-testing, avoid trapping the user in an
        // unclickable window by keeping pointer input active.
        Ok(())
    }

    fn set_always_on_top(&self, window: &WebviewWindow, enabled: bool) -> Result<(), String> {
        window
            .set_always_on_top(enabled)
            .map_err(|e| format!("Failed to set always_on_top: {e}"))
    }
}
