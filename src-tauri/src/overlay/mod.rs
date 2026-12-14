use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

pub mod fallback;

#[cfg(target_os = "linux")]
pub mod wayland_layer_shell;

#[cfg(target_os = "windows")]
pub mod windows_overlay;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct ScreenRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayCapabilities {
    pub backend: String,
    pub os: String,
    pub supports_layer_shell: bool,
    pub supports_click_through: bool,
    pub supports_always_on_top: bool,
    pub is_wayland: bool,
}

pub struct OverlayInner {
    pub click_through_enabled: bool,
    pub always_on_top: bool,
    pub interactive_regions: Vec<ScreenRect>,
}

impl Default for OverlayInner {
    fn default() -> Self {
        Self {
            click_through_enabled: true,
            always_on_top: true,
            interactive_regions: Vec::new(),
        }
    }
}

pub struct OverlayState {
    pub inner: Mutex<OverlayInner>,
    pub backend: Box<dyn OverlayBackend>,
}

impl OverlayState {
    pub fn new(backend: Box<dyn OverlayBackend>) -> Self {
        Self {
            inner: Mutex::new(OverlayInner::default()),
            backend,
        }
    }
}

pub trait OverlayBackend: Send + Sync {
    fn capabilities(&self) -> OverlayCapabilities;

    fn init_window(&self, window: &WebviewWindow) -> Result<(), String>;

    fn apply_interactive_regions(
        &self,
        window: &WebviewWindow,
        regions: &[ScreenRect],
        click_through_enabled: bool,
    ) -> Result<(), String>;

    fn set_always_on_top(&self, window: &WebviewWindow, enabled: bool) -> Result<(), String>;
}

pub fn create_overlay_backend() -> Box<dyn OverlayBackend> {
    #[cfg(target_os = "linux")]
    {
        if wayland_layer_shell::is_layer_shell_supported() {
            return Box::new(wayland_layer_shell::WaylandLayerShellBackend);
        }
    }

    #[cfg(target_os = "windows")]
    {
        return Box::new(windows_overlay::WindowsOverlayBackend::new());
    }

    #[allow(unreachable_code)]
    Box::new(fallback::FallbackOverlayBackend)
}
