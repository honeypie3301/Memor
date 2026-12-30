use crate::models::BrowserInfo;
use include_dir::{include_dir, Dir};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

static BUNDLED_EXTENSION: Dir<'_> = include_dir!("$CARGO_MANIFEST_DIR/../extension");

pub fn stage_extension_files(dest_dir: &Path) -> Result<String, String> {
    fs::create_dir_all(dest_dir).map_err(|e| format!("Failed creating extension dir: {e}"))?;
    extract_dir(&BUNDLED_EXTENSION, dest_dir)?;
    Ok(dest_dir.to_string_lossy().to_string())
}

fn extract_dir(dir: &Dir<'_>, dest: &Path) -> Result<(), String> {
    for file in dir.files() {
        let rel = file.path();
        if rel.to_string_lossy().ends_with(".test.mjs") {
            continue;
        }
        let target = dest.join(rel);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Dir create failed: {e}"))?;
        }
        fs::write(&target, file.contents()).map_err(|e| format!("File write failed: {e}"))?;
    }
    for sub in dir.dirs() {
        extract_dir(sub, dest)?;
    }
    Ok(())
}

pub fn detect_windows_browsers() -> Vec<BrowserInfo> {
    let local_app = std::env::var("LOCALAPPDATA").unwrap_or_default();
    let app_data = std::env::var("APPDATA").unwrap_or_default();
    let prog_files = std::env::var("ProgramFiles").unwrap_or_else(|_| "C:\\Program Files".to_string());
    let prog_x86 =
        std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| "C:\\Program Files (x86)".to_string());
    let running_paths = list_running_process_paths();

    let opera_gx_exe = find_first_existing(&[
        format!("{local_app}\\Programs\\Opera GX\\opera.exe"),
        format!("{local_app}\\Programs\\Opera GX\\launcher.exe"),
        format!("{prog_files}\\Opera GX\\opera.exe"),
    ]);
    let opera_gx_ext = check_chromium_preferences_for_extension(&[
        format!("{app_data}\\Opera Software\\Opera GX Stable\\Preferences"),
        format!("{app_data}\\Opera Software\\Opera GX Stable\\Secure Preferences"),
    ]);

    let opera_exe = find_first_existing(&[
        format!("{local_app}\\Programs\\Opera\\opera.exe"),
        format!("{prog_files}\\Opera\\opera.exe"),
    ]);
    let opera_ext = check_chromium_preferences_for_extension(&[
        format!("{app_data}\\Opera Software\\Opera Stable\\Preferences"),
        format!("{app_data}\\Opera Software\\Opera Stable\\Secure Preferences"),
    ]);

    let chrome_exe = find_first_existing(&[
        format!("{prog_files}\\Google\\Chrome\\Application\\chrome.exe"),
        format!("{prog_x86}\\Google\\Chrome\\Application\\chrome.exe"),
        format!("{local_app}\\Google\\Chrome\\Application\\chrome.exe"),
    ]);
    let chrome_ext = check_chromium_preferences_for_extension(&[
        format!("{local_app}\\Google\\Chrome\\User Data\\Default\\Preferences"),
        format!("{local_app}\\Google\\Chrome\\User Data\\Default\\Secure Preferences"),
    ]);

    let edge_exe = find_first_existing(&[
        format!("{prog_x86}\\Microsoft\\Edge\\Application\\msedge.exe"),
        format!("{prog_files}\\Microsoft\\Edge\\Application\\msedge.exe"),
    ]);
    let edge_ext = check_chromium_preferences_for_extension(&[
        format!("{local_app}\\Microsoft\\Edge\\User Data\\Default\\Preferences"),
        format!("{local_app}\\Microsoft\\Edge\\User Data\\Default\\Secure Preferences"),
    ]);

    let firefox_exe = find_first_existing(&[
        format!("{prog_files}\\Mozilla Firefox\\firefox.exe"),
        format!("{prog_x86}\\Mozilla Firefox\\firefox.exe"),
    ]);

    vec![
        BrowserInfo {
            id: "opera_gx".to_string(),
            name: "Opera GX".to_string(),
            priority: 1,
            support_tier: "primary".to_string(),
            installed: opera_gx_exe.is_some(),
            running: is_browser_running(
                &running_paths,
                opera_gx_exe.as_deref(),
                "opera.exe",
                Some("\\opera gx\\"),
            ),
            extension_installed: opera_gx_ext,
            executable_path: opera_gx_exe,
            extensions_url: "opera://extensions".to_string(),
            notes: "Primary Chromium MV3 target.".to_string(),
        },
        BrowserInfo {
            id: "opera".to_string(),
            name: "Opera".to_string(),
            priority: 2,
            support_tier: "supported".to_string(),
            installed: opera_exe.is_some(),
            running: is_browser_running(
                &running_paths,
                opera_exe.as_deref(),
                "opera.exe",
                Some("\\opera\\"),
            ),
            extension_installed: opera_ext,
            executable_path: opera_exe,
            extensions_url: "opera://extensions".to_string(),
            notes: "Supported Chromium MV3 target.".to_string(),
        },
        BrowserInfo {
            id: "chrome".to_string(),
            name: "Google Chrome".to_string(),
            priority: 3,
            support_tier: "supported".to_string(),
            installed: chrome_exe.is_some(),
            running: is_browser_running(
                &running_paths,
                chrome_exe.as_deref(),
                "chrome.exe",
                None,
            ),
            extension_installed: chrome_ext,
            executable_path: chrome_exe,
            extensions_url: "chrome://extensions".to_string(),
            notes: "Supported Chromium MV3 target.".to_string(),
        },
        BrowserInfo {
            id: "edge".to_string(),
            name: "Microsoft Edge".to_string(),
            priority: 4,
            support_tier: "supported".to_string(),
            installed: edge_exe.is_some(),
            running: is_browser_running(
                &running_paths,
                edge_exe.as_deref(),
                "msedge.exe",
                None,
            ),
            extension_installed: edge_ext,
            executable_path: edge_exe,
            extensions_url: "edge://extensions".to_string(),
            notes: "Supported Chromium MV3 target.".to_string(),
        },
        BrowserInfo {
            id: "firefox".to_string(),
            name: "Mozilla Firefox".to_string(),
            priority: 5,
            support_tier: "experimental".to_string(),
            installed: firefox_exe.is_some(),
            running: is_browser_running(
                &running_paths,
                firefox_exe.as_deref(),
                "firefox.exe",
                None,
            ),
            extension_installed: false,
            executable_path: firefox_exe,
            extensions_url: "about:debugging#/runtime/this-firefox".to_string(),
            notes: "Experimental detection only; Chromium MV3 browsers are verified first.".to_string(),
        },
    ]
}

pub fn is_browser_running(
    running_paths: &[String],
    exe_path: Option<&str>,
    fallback_exe_name: &str,
    path_marker: Option<&str>,
) -> bool {
    let exe_name_lower = fallback_exe_name.to_ascii_lowercase();

    if let Some(installed_exe) = exe_path {
        let normalized_exe = installed_exe.replace('/', "\\").to_ascii_lowercase();
        let install_dir = Path::new(&normalized_exe)
            .parent()
            .map(|p| format!("{}\\", p.to_string_lossy().trim_end_matches('\\')));

        for proc_path in running_paths {
            let norm_proc = proc_path.replace('/', "\\").to_ascii_lowercase();
            if norm_proc == normalized_exe {
                return true;
            }
            let exe_suffix = format!("\\{exe_name_lower}");
            if let Some(ref dir_prefix) = install_dir {
                if norm_proc.starts_with(dir_prefix) && norm_proc.ends_with(&exe_suffix) {
                    return true;
                }
            }
        }
        return false;
    }

    if let Some(marker) = path_marker {
        let marker_lower = marker.to_ascii_lowercase();
        return running_paths.iter().any(|p| {
            let norm = p.replace('/', "\\").to_ascii_lowercase();
            norm.contains(&marker_lower) && norm.ends_with(&exe_name_lower)
        });
    }

    let suffix = format!("\\{exe_name_lower}");
    running_paths.iter().any(|p| {
        let norm = p.replace('/', "\\").to_ascii_lowercase();
        norm == exe_name_lower || norm.ends_with(&suffix)
    })
}

pub fn launch_browser_extensions_page(browser_id: &str) -> (bool, String, String) {
    let browsers = detect_windows_browsers();
    let Some(target) = browsers.into_iter().find(|b| b.id == browser_id) else {
        return (
            false,
            "opera://extensions".to_string(),
            "Unknown browser selection.".to_string(),
        );
    };

    if let Some(exe) = target.executable_path {
        let spawn_res = Command::new(&exe).arg(&target.extensions_url).spawn();
        if spawn_res.is_ok() {
            return (
                true,
                target.extensions_url.clone(),
                format!("Opened {} extensions page. Enable Developer mode and click Load unpacked.", target.name),
            );
        }
    }

    (
        false,
        target.extensions_url.clone(),
        format!(
            "Could not launch {} directly. Copy {} into the browser address bar.",
            target.name, target.extensions_url
        ),
    )
}

fn find_first_existing(candidates: &[String]) -> Option<String> {
    for c in candidates {
        if !c.is_empty() && PathBuf::from(c).exists() {
            return Some(c.clone());
        }
    }
    None
}

fn check_chromium_preferences_for_extension(pref_paths: &[String]) -> bool {
    for p in pref_paths {
        if let Ok(content) = fs::read_to_string(p) {
            if content.contains("Memor Sight") || content.contains("X Activity Logger") {
                return true;
            }
        }
    }
    false
}

fn list_running_process_paths() -> Vec<String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
        use windows_sys::Win32::System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        };
        use windows_sys::Win32::System::Threading::{
            OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
        };

        let mut paths = Vec::new();
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
                return paths;
            }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

            if Process32FirstW(snapshot, &mut entry) != 0 {
                loop {
                    let pid = entry.th32ProcessID;
                    if pid > 0 {
                        let proc_handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                        if !proc_handle.is_null() {
                            let mut buf = [0u16; 1024];
                            let mut len = buf.len() as u32;
                            if QueryFullProcessImageNameW(proc_handle, 0, buf.as_mut_ptr(), &mut len) != 0
                            {
                                let path = String::from_utf16_lossy(&buf[..len as usize]);
                                paths.push(path.to_ascii_lowercase());
                            }
                            CloseHandle(proc_handle);
                        }
                    }
                    if Process32NextW(snapshot, &mut entry) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snapshot);
        }
        return paths;
    }
    #[cfg(not(windows))]
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::is_browser_running;

    #[test]
    fn distinguishes_opera_gx_from_regular_opera_by_executable_path() {
        let running = vec![
            r"c:\users\dev\appdata\local\programs\opera gx\114.0.5282.185\opera.exe".to_string(),
            r"c:\program files\google\chrome\application\chrome.exe".to_string(),
        ];

        let gx_exe = Some(r"C:\Users\dev\AppData\Local\Programs\Opera GX\opera.exe");
        let opera_exe = Some(r"C:\Users\dev\AppData\Local\Programs\Opera\opera.exe");

        assert!(is_browser_running(&running, gx_exe, "opera.exe", Some("\\opera gx\\")));
        assert!(!is_browser_running(&running, opera_exe, "opera.exe", Some("\\opera\\")));
    }

    #[test]
    fn marks_both_only_when_both_paths_are_running() {
        let running = vec![
            r"c:\users\dev\appdata\local\programs\opera gx\opera.exe".to_string(),
            r"c:\users\dev\appdata\local\programs\opera\opera.exe".to_string(),
        ];
        let gx_exe = Some(r"C:\Users\dev\AppData\Local\Programs\Opera GX\launcher.exe");
        let opera_exe = Some(r"C:\Users\dev\AppData\Local\Programs\Opera\opera.exe");

        assert!(is_browser_running(&running, gx_exe, "opera.exe", Some("\\opera gx\\")));
        assert!(is_browser_running(&running, opera_exe, "opera.exe", Some("\\opera\\")));
    }

    #[test]
    fn marker_fallback_distinguishes_opera_gx_when_exe_path_missing() {
        let running = vec![
            r"c:\custom\opera gx\114.0.5282.185\opera.exe".to_string(),
        ];
        assert!(is_browser_running(&running, None, "opera.exe", Some("\\opera gx\\")));
        assert!(!is_browser_running(&running, None, "opera.exe", Some("\\opera\\")));
    }
}
