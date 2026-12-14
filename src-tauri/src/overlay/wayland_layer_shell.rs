use std::ffi::CString;
use std::os::raw::{c_char, c_int};

use gdk::cairo;
use gdk::prelude::*;
use gtk::glib::translate::ToGlibPtr;
use gtk::prelude::*;
use tauri::WebviewWindow;

use super::{OverlayBackend, OverlayCapabilities, ScreenRect};

#[repr(C)]
#[allow(dead_code)]
#[derive(Copy, Clone)]
enum GtkLayerShellLayer {
    Background = 0,
    Bottom = 1,
    Top = 2,
    Overlay = 3,
}

#[repr(C)]
#[derive(Copy, Clone)]
enum GtkLayerShellEdge {
    Left = 0,
    Right = 1,
    Top = 2,
    Bottom = 3,
}

#[repr(C)]
#[allow(dead_code)]
#[derive(Copy, Clone)]
enum GtkLayerShellKeyboardMode {
    None = 0,
    Exclusive = 1,
    OnDemand = 2,
}

#[link(name = "gtk-layer-shell")]
extern "C" {
    fn gtk_layer_is_supported() -> c_int;
    fn gtk_layer_init_for_window(window: *mut gtk::ffi::GtkWindow);
    fn gtk_layer_set_layer(window: *mut gtk::ffi::GtkWindow, layer: GtkLayerShellLayer);
    fn gtk_layer_set_anchor(
        window: *mut gtk::ffi::GtkWindow,
        edge: GtkLayerShellEdge,
        anchor_to_edge: c_int,
    );
    fn gtk_layer_set_exclusive_zone(window: *mut gtk::ffi::GtkWindow, exclusive_zone: c_int);
    fn gtk_layer_set_keyboard_mode(
        window: *mut gtk::ffi::GtkWindow,
        mode: GtkLayerShellKeyboardMode,
    );
    fn gtk_layer_set_namespace(window: *mut gtk::ffi::GtkWindow, name_space: *const c_char);
}

pub fn is_layer_shell_supported() -> bool {
    if std::env::var_os("WAYLAND_DISPLAY").is_none() {
        return false;
    }
    if gtk::is_initialized() {
        return unsafe { gtk_layer_is_supported() != 0 };
    }
    true
}

pub struct WaylandLayerShellBackend;

impl OverlayBackend for WaylandLayerShellBackend {
    fn capabilities(&self) -> OverlayCapabilities {
        OverlayCapabilities {
            backend: "wayland-layer-shell".to_string(),
            os: "linux".to_string(),
            supports_layer_shell: true,
            supports_click_through: true,
            supports_always_on_top: true,
            is_wayland: true,
        }
    }

    fn init_window(&self, window: &WebviewWindow) -> Result<(), String> {
        let win_clone = window.clone();
        window
            .run_on_main_thread(move || {
                let Ok(gtk_win) = win_clone.gtk_window() else {
                    return;
                };

                gtk_win.set_app_paintable(true);
                gtk_win.set_decorated(false);
                if let Some(screen) = GtkWindowExt::screen(&gtk_win) {
                    if let Some(visual) = screen.rgba_visual() {
                        gtk_win.set_visual(Some(&visual));
                    }
                }

                unsafe {
                    if gtk_layer_is_supported() != 0 {
                        let ptr: *mut gtk::ffi::GtkWindow =
                            gtk_win.upcast_ref::<gtk::Window>().to_glib_none().0;
                        gtk_layer_init_for_window(ptr);
                        gtk_layer_set_layer(ptr, GtkLayerShellLayer::Overlay);
                        gtk_layer_set_anchor(ptr, GtkLayerShellEdge::Top, 1);
                        gtk_layer_set_anchor(ptr, GtkLayerShellEdge::Bottom, 1);
                        gtk_layer_set_anchor(ptr, GtkLayerShellEdge::Left, 1);
                        gtk_layer_set_anchor(ptr, GtkLayerShellEdge::Right, 1);
                        gtk_layer_set_exclusive_zone(ptr, -1);
                        gtk_layer_set_keyboard_mode(ptr, GtkLayerShellKeyboardMode::OnDemand);
                        if let Ok(ns) = CString::new("gacha-models-overlay") {
                            gtk_layer_set_namespace(ptr, ns.as_ptr());
                        }
                    }
                }
            })
            .map_err(|e| format!("Failed to initialize Wayland layer-shell: {e}"))
    }

    fn apply_interactive_regions(
        &self,
        window: &WebviewWindow,
        regions: &[ScreenRect],
        click_through_enabled: bool,
    ) -> Result<(), String> {
        let regions_vec = regions.to_vec();
        let win_clone = window.clone();

        window
            .run_on_main_thread(move || {
                let Ok(gtk_win) = win_clone.gtk_window() else {
                    return;
                };

                if !click_through_enabled {
                    gtk_win.input_shape_combine_region(None);
                    if let Some(gdk_win) = gtk_win.window() {
                        let alloc = gtk_win.allocation();
                        let full = cairo::Region::create_rectangle(&cairo::RectangleInt::new(
                            0,
                            0,
                            alloc.width().max(1),
                            alloc.height().max(1),
                        ));
                        gdk_win.input_shape_combine_region(&full, 0, 0);
                        gtk_win.input_shape_combine_region(Some(&full));
                    }
                    return;
                }

                let combined = cairo::Region::create();
                for rect in &regions_vec {
                    if rect.width <= 0.0 || rect.height <= 0.0 {
                        continue;
                    }
                    let cairo_rect = cairo::RectangleInt::new(
                        rect.x.floor() as i32,
                        rect.y.floor() as i32,
                        rect.width.ceil().max(1.0) as i32,
                        rect.height.ceil().max(1.0) as i32,
                    );
                    let _ = combined.union_rectangle(&cairo_rect);
                }

                gtk_win.input_shape_combine_region(Some(&combined));
                if let Some(gdk_win) = gtk_win.window() {
                    gdk_win.input_shape_combine_region(&combined, 0, 0);
                }
            })
            .map_err(|e| format!("Failed to apply Wayland input region: {e}"))
    }

    fn set_always_on_top(&self, window: &WebviewWindow, enabled: bool) -> Result<(), String> {
        let win_clone = window.clone();
        window
            .run_on_main_thread(move || {
                let Ok(gtk_win) = win_clone.gtk_window() else {
                    return;
                };
                unsafe {
                    if gtk_layer_is_supported() != 0 {
                        let ptr: *mut gtk::ffi::GtkWindow =
                            gtk_win.upcast_ref::<gtk::Window>().to_glib_none().0;
                        let layer = if enabled {
                            GtkLayerShellLayer::Overlay
                        } else {
                            GtkLayerShellLayer::Bottom
                        };
                        gtk_layer_set_layer(ptr, layer);
                    } else {
                        gtk_win.set_keep_above(enabled);
                    }
                }
            })
            .map_err(|e| format!("Failed to update layer: {e}"))
    }
}
