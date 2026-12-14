mod assets_protocol;
mod overlay;

use tauri::{
    image::Image,
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, State, WebviewWindow,
};

use overlay::{create_overlay_backend, OverlayCapabilities, OverlayState, ScreenRect};

#[tauri::command]
fn get_overlay_capabilities(state: State<'_, OverlayState>) -> OverlayCapabilities {
    state.backend.capabilities()
}

#[tauri::command]
fn set_interactive_regions(
    window: WebviewWindow,
    state: State<'_, OverlayState>,
    regions: Vec<ScreenRect>,
) -> Result<(), String> {
    let click_through = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "Overlay state lock poisoned".to_string())?;
        guard.interactive_regions = regions.clone();
        guard.click_through_enabled
    };

    state
        .backend
        .apply_interactive_regions(&window, &regions, click_through)
}

#[tauri::command]
fn set_click_through_enabled(
    window: WebviewWindow,
    state: State<'_, OverlayState>,
    enabled: bool,
) -> Result<(), String> {
    let regions = {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "Overlay state lock poisoned".to_string())?;
        guard.click_through_enabled = enabled;
        guard.interactive_regions.clone()
    };

    state
        .backend
        .apply_interactive_regions(&window, &regions, enabled)
}

#[tauri::command]
fn set_always_on_top(
    window: WebviewWindow,
    state: State<'_, OverlayState>,
    enabled: bool,
) -> Result<(), String> {
    {
        let mut guard = state
            .inner
            .lock()
            .map_err(|_| "Overlay state lock poisoned".to_string())?;
        guard.always_on_top = enabled;
    }

    state.backend.set_always_on_top(&window, enabled)
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

fn setup_tray(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let toggle_controls =
        MenuItem::with_id(app, "toggle_controls", "Show / Hide Controls", true, None::<&str>)?;
    let click_through_item =
        CheckMenuItem::with_id(app, "click_through", "Click-Through Empty Space", true, true, None::<&str>)?;
    let always_on_top_item =
        CheckMenuItem::with_id(app, "always_on_top", "Always on Top", true, true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &toggle_controls,
            &click_through_item,
            &always_on_top_item,
            &sep,
            &quit_item,
        ],
    )?;

    let icon_bytes = include_bytes!("../icons/32x32.png");
    let icon = Image::from_bytes(icon_bytes)?;

    let click_item_clone = click_through_item.clone();
    let top_item_clone = always_on_top_item.clone();

    TrayIconBuilder::with_id("main-tray")
        .icon(icon)
        .tooltip("Gacha Models Companion")
        .menu(&menu)
        .on_menu_event(move |app, event| match event.id().as_ref() {
            "toggle_controls" => {
                let _ = app.emit("overlay://toggle-controls", ());
            }
            "click_through" => {
                let checked = click_item_clone.is_checked().unwrap_or(true);
                if let Some(window) = app.get_webview_window("main") {
                    let state = app.state::<OverlayState>();
                    let regions = {
                        if let Ok(mut guard) = state.inner.lock() {
                            guard.click_through_enabled = checked;
                            guard.interactive_regions.clone()
                        } else {
                            Vec::new()
                        }
                    };
                    let _ = state
                        .backend
                        .apply_interactive_regions(&window, &regions, checked);
                }
                let _ = app.emit("overlay://set-click-through", checked);
            }
            "always_on_top" => {
                let checked = top_item_clone.is_checked().unwrap_or(true);
                if let Some(window) = app.get_webview_window("main") {
                    let state = app.state::<OverlayState>();
                    if let Ok(mut guard) = state.inner.lock() {
                        guard.always_on_top = checked;
                    }
                    let _ = state.backend.set_always_on_top(&window, checked);
                }
                let _ = app.emit("overlay://set-always-on-top", checked);
            }
            "quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let assets_root = assets_protocol::resolve_assets_root();
    let backend = create_overlay_backend();

    tauri::Builder::default()
        .manage(OverlayState::new(backend))
        .register_uri_scheme_protocol("gacha-assets", move |_ctx, request| {
            assets_protocol::handle_assets_request(&assets_root, &request)
        })
        .invoke_handler(tauri::generate_handler![
            get_overlay_capabilities,
            set_interactive_regions,
            set_click_through_enabled,
            set_always_on_top,
            quit_app
        ])
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let state = app.state::<OverlayState>();
                let _ = state.backend.init_window(&window);
                let _ = window.show();
            }
            let _ = setup_tray(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Gacha Models Tauri shell");
}
