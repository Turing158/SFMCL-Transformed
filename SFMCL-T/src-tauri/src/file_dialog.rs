//! GTK's default chooser can reuse a size larger than the current Wayland
//! output. Give it a parent and advertise limits before its first configure.

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub struct Options {
    #[serde(default)]
    save: bool,
    #[serde(default)]
    directory: bool,
    title: Option<String>,
    default_path: Option<String>,
    #[serde(default)]
    filters: Vec<Filter>,
}

#[derive(serde::Deserialize)]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
struct Filter {
    name: String,
    extensions: Vec<String>,
}

#[tauri::command]
pub async fn linux_file_dialog(
    window: tauri::WebviewWindow,
    options: Options,
) -> Result<Option<String>, String> {
    #[cfg(target_os = "linux")]
    {
        if window.label() != "main" {
            return Err("此窗口不能打开文件选择器".into());
        }
        if options.save && options.directory {
            return Err("保存文件不能同时选择文件夹".into());
        }
        let strings = options
            .title
            .iter()
            .chain(options.default_path.iter())
            .chain(
                options
                    .filters
                    .iter()
                    .flat_map(|f| std::iter::once(&f.name).chain(f.extensions.iter())),
            );
        if strings.into_iter().any(|value| value.contains('\0')) {
            return Err("文件选择器参数包含无效字符".into());
        }
        let (sender, mut receiver) = tauri::async_runtime::channel(1);
        let owner = window.clone();
        window
            .run_on_main_thread(move || {
                if let Err(error) = show(&owner, options, sender.clone()) {
                    let _ = sender.try_send(Err(error));
                }
            })
            .map_err(|e| e.to_string())?;
        receiver.recv().await.ok_or("文件选择器已关闭")?
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (window, options);
        Err("当前系统使用平台文件选择器".into())
    }
}

#[cfg(target_os = "linux")]
fn show(
    window: &tauri::WebviewWindow,
    options: Options,
    sender: tauri::async_runtime::Sender<Result<Option<String>, String>>,
) -> Result<(), String> {
    use gtk::{gdk, prelude::*};
    use tauri::Manager;

    let parent = window.gtk_window().map_err(|e| e.to_string())?;
    let action = if options.save {
        gtk::FileChooserAction::Save
    } else if options.directory {
        gtk::FileChooserAction::SelectFolder
    } else {
        gtk::FileChooserAction::Open
    };
    let dialog = gtk::FileChooserDialog::with_buttons(
        Some(options.title.as_deref().unwrap_or(if options.save {
            "保存文件"
        } else if options.directory {
            "选择文件夹"
        } else {
            "选择文件"
        })),
        Some(&parent),
        action,
        &[
            ("取消", gtk::ResponseType::Cancel),
            (
                if options.save { "保存" } else { "选择" },
                gtk::ResponseType::Accept,
            ),
        ],
    );
    dialog.set_modal(true);
    dialog.set_destroy_with_parent(true);
    dialog.set_do_overwrite_confirmation(options.save);
    dialog.set_default_response(gtk::ResponseType::Accept);
    if let Some(surface) = parent.window() {
        if let Some(monitor) = surface.display().monitor_at_window(&surface) {
            let area = monitor.workarea();
            let geometry = gdk::Geometry::new(
                0,
                0,
                (area.width() - 40).max(1),
                (area.height() - 40).max(1),
                0,
                0,
                0,
                0,
                0.0,
                0.0,
                gdk::Gravity::NorthWest,
            );
            dialog.set_geometry_hints(
                None::<&gtk::Widget>,
                Some(&geometry),
                gdk::WindowHints::MAX_SIZE,
            );
        }
    }
    for filter in options.filters {
        let native = gtk::FileFilter::new();
        native.set_name(Some(&filter.name));
        for extension in filter.extensions {
            native.add_pattern(&if extension == "*" {
                "*".into()
            } else {
                format!("*.{extension}")
            });
        }
        dialog.add_filter(native);
    }
    if let Some(path) = options.default_path {
        let path = std::path::Path::new(&path);
        if path.is_dir() {
            dialog.set_current_folder(path);
        } else if options.save {
            if let Some(parent) = path.parent() {
                dialog.set_current_folder(parent);
            }
            if let Some(name) = path.file_name() {
                dialog.set_current_name(&name.to_string_lossy());
            }
        } else {
            dialog.set_filename(path);
        }
    }
    let app = window.app_handle().clone();
    let response_sender = sender.clone();
    dialog.connect_response(move |dialog, response| {
        let result = if response == gtk::ResponseType::Accept {
            dialog
                .filename()
                .map(|path| {
                    // Match the existing dialog plugin's asset access grants.
                    let scopes = app.state::<tauri::scope::Scopes>();
                    if options.directory {
                        scopes.allow_directory(&path, true)
                    } else {
                        scopes.allow_file(&path)
                    }
                    .map(|()| path.to_string_lossy().into_owned())
                    .map_err(|e| e.to_string())
                })
                .transpose()
        } else {
            Ok(None)
        };
        let _ = response_sender.try_send(result);
        unsafe { dialog.destroy() };
    });
    dialog.connect_destroy(move |_| {
        let _ = sender.try_send(Ok(None));
    });
    dialog.show();
    Ok(())
}
