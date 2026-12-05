//! 117 全局呼出快捷键（只有 Windows 桌面）。按下时把主窗口带到前台，并告诉界面
//! 「按下时窗口本来是不是就在最前面」；要不要跳到笔记页、要不要送回后台由界面决定。

#[cfg(windows)]
mod imp {
  use std::{ptr, sync::Mutex, thread, time::Duration};
  use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
  use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
  use windows_sys::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
  use windows_sys::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetForegroundWindow, GetWindowThreadProcessId, SetForegroundWindow,
  };

  static CURRENT: Mutex<Option<Shortcut>> = Mutex::new(None);

  pub fn plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri_plugin_global_shortcut::Builder::new()
      .with_handler(|app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
          pressed(app);
        }
      })
      .build()
  }

  /// Windows 可能拒绝普通 set_focus；借当前前台线程的输入状态置前，并实际检查前台 HWND。
  fn force_foreground(window: &WebviewWindow) -> bool {
    let hwnd = match window.hwnd() {
      Ok(hwnd) => hwnd.0 as *mut std::ffi::c_void,
      Err(error) => {
        log::warn!("取得呼出窗口句柄失败：{error}");
        return false;
      }
    };
    unsafe {
      let foreground = GetForegroundWindow();
      let foreground_thread = GetWindowThreadProcessId(foreground, ptr::null_mut());
      let current_thread = GetCurrentThreadId();
      let attached = foreground_thread != 0
        && foreground_thread != current_thread
        && AttachThreadInput(current_thread, foreground_thread, 1) != 0;
      let raised = BringWindowToTop(hwnd) != 0;
      let foregrounded = SetForegroundWindow(hwnd) != 0;
      if attached {
        AttachThreadInput(current_thread, foreground_thread, 0);
      }
      let front = GetForegroundWindow() == hwnd;
      if !front {
        log::warn!("呼出窗口置前未成功：BringWindowToTop={raised}，SetForegroundWindow={foregrounded}");
      }
      front
    }
  }

  fn restore_front(window: &WebviewWindow) {
    for attempt in 0..2 {
      if attempt > 0 {
        thread::sleep(Duration::from_millis(50));
      }
      let _ = window.set_focus();
      if force_foreground(window) {
        return;
      }
    }
    log::warn!("呼出窗口两次置前都没成功");
  }

  fn pressed(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let front = window.is_focused().unwrap_or(false)
      && window.is_visible().unwrap_or(false)
      && !window.is_minimized().unwrap_or(false);
    if !front {
      let _ = window.show();
      let _ = window.unminimize();
      restore_front(&window);
    }
    if let Err(error) = window.emit("worddrip-summon", front) {
      log::warn!("发送呼出事件失败：{error}");
    }
  }

  /// 先注册新的、成功后才摘旧的：新组合被占用时旧组合照常可用。
  pub fn set(app: &AppHandle, accelerator: Option<String>) -> Result<(), String> {
    let next = match accelerator {
      Some(text) => Some(text.parse::<Shortcut>().map_err(|error| format!("unsupported: {error}"))?),
      None => None,
    };
    let shortcuts = app.global_shortcut();
    let mut current = CURRENT.lock().map_err(|error| error.to_string())?;
    if let Some(shortcut) = next {
      if !shortcuts.is_registered(shortcut) {
        shortcuts.register(shortcut).map_err(|error| format!("occupied: {error}"))?;
      }
    }
    if let Some(old) = current.take() {
      if Some(old) != next {
        if let Err(error) = shortcuts.unregister(old) {
          log::warn!("取消旧的全局快捷键失败：{error}");
        }
      }
    }
    *current = next;
    Ok(())
  }
}

#[cfg(windows)]
pub use imp::plugin;

/// accelerator 为空 = 关掉。出错信息以 "occupied" 或 "unsupported" 开头。
#[tauri::command]
pub fn summon_set(app: tauri::AppHandle, accelerator: Option<String>) -> Result<(), String> {
  #[cfg(windows)]
  return imp::set(&app, accelerator);
  #[cfg(not(windows))]
  {
    let _ = (app, accelerator);
    Err("unsupported: 只有 Windows 版有全局快捷键".into())
  }
}

/// 把主窗口送回后台（最小化）。
#[tauri::command]
pub fn summon_hide(window: tauri::WebviewWindow) -> Result<(), String> {
  #[cfg(not(any(target_os = "android", target_os = "ios")))]
  return window.minimize().map_err(|error| error.to_string());
  #[cfg(any(target_os = "android", target_os = "ios"))]
  {
    let _ = window;
    Ok(())
  }
}
