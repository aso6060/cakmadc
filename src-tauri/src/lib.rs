use serde::Serialize;
use std::collections::HashMap;
use std::io::Write;
use std::net::{TcpListener as StdTcpListener, TcpStream as StdTcpStream};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex,
};
use std::time::Instant;
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tokio::io::{AsyncBufReadExt, BufReader};

const SINGLE_INSTANCE_ADDR: &str = "127.0.0.1:47629";
const ALLOWED_UPDATE_PREFIX: &str = "https://github.com/aso6060/cakmadc/releases/download/";

fn cleanup_old_update_files() {
    if let Ok(exe) = std::env::current_exe() {
        let mut old_os = exe.as_os_str().to_os_string();
        old_os.push(".old");
        let _ = std::fs::remove_file(PathBuf::from(old_os));
        let mut new_os = exe.as_os_str().to_os_string();
        new_os.push(".new");
        let _ = std::fs::remove_file(PathBuf::from(new_os));
    }
}

struct CloseToTray(Arc<AtomicBool>);
struct InVoice(Arc<AtomicBool>);
struct CpuTracker(Mutex<HashMap<u32, (u64, Instant)>>);
struct PendingInvite(Mutex<Option<String>>);
struct SystemAudioState(Mutex<Option<Arc<AtomicBool>>>);

fn b64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 { TABLE[((triple >> 6) & 0x3F) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { TABLE[(triple & 0x3F) as usize] as char } else { '=' });
    }
    out
}

struct MouseBind {
    action: String,
    vk: i32,
    ctrl: bool,
    alt: bool,
    shift: bool,
    was_down: bool,
}

struct PttBind {
    vk: i32,
    was_down: bool,
}

struct InputWatchState {
    mouse_binds: Vec<MouseBind>,
    ptt: Option<PttBind>,
}

struct InputWatcher(Arc<(Mutex<InputWatchState>, Condvar)>);

fn code_to_vk(code: &str) -> Option<i32> {
    match code {
        "MouseLeft" => Some(0x01),
        "MouseRight" => Some(0x02),
        "MouseMiddle" => Some(0x04),
        "Mouse4" => Some(0x05),
        "Mouse5" => Some(0x06),
        "Space" => Some(0x20),
        "Tab" => Some(0x09),
        "CapsLock" => Some(0x14),
        "Backquote" => Some(0xC0),
        "Minus" => Some(0xBD),
        "Equal" => Some(0xBB),
        "BracketLeft" => Some(0xDB),
        "BracketRight" => Some(0xDD),
        "Backslash" => Some(0xDC),
        "Semicolon" => Some(0xBA),
        "Quote" => Some(0xDE),
        "Comma" => Some(0xBC),
        "Period" => Some(0xBE),
        "Slash" => Some(0xBF),
        "Insert" => Some(0x2D),
        "Delete" => Some(0x2E),
        "Home" => Some(0x24),
        "End" => Some(0x23),
        "PageUp" => Some(0x21),
        "PageDown" => Some(0x22),
        "ControlLeft" | "ControlRight" => Some(0x11),
        "AltLeft" | "AltRight" => Some(0x12),
        "ShiftLeft" | "ShiftRight" => Some(0x10),
        _ => {
            if let Some(rest) = code.strip_prefix("Key") {
                let b = rest.as_bytes();
                if b.len() == 1 && b[0].is_ascii_uppercase() {
                    return Some(b[0] as i32);
                }
            }
            if let Some(rest) = code.strip_prefix("Digit") {
                let b = rest.as_bytes();
                if b.len() == 1 && b[0].is_ascii_digit() {
                    return Some(b[0] as i32);
                }
            }
            if let Some(rest) = code.strip_prefix("Numpad") {
                let b = rest.as_bytes();
                if b.len() == 1 && b[0].is_ascii_digit() {
                    return Some(0x60 + (b[0] - b'0') as i32);
                }
            }
            if let Some(rest) = code.strip_prefix('F') {
                if let Ok(n) = rest.parse::<i32>() {
                    if (1..=12).contains(&n) {
                        return Some(0x70 + (n - 1));
                    }
                }
            }
            None
        }
    }
}

fn parse_mouse_accel(accel: &str) -> Option<(i32, bool, bool, bool)> {
    let mut ctrl = false;
    let mut alt = false;
    let mut shift = false;
    let mut mouse_vk: Option<i32> = None;
    for part in accel.split('+').map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if part.eq_ignore_ascii_case("Control") || part.eq_ignore_ascii_case("Ctrl") {
            ctrl = true;
        } else if part.eq_ignore_ascii_case("Alt") {
            alt = true;
        } else if part.eq_ignore_ascii_case("Shift") {
            shift = true;
        } else if part.starts_with("Mouse") {
            mouse_vk = code_to_vk(part);
        } else {
            return None;
        }
    }
    mouse_vk.map(|vk| (vk, ctrl, alt, shift))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ProcessMetric {
    pid: u32,
    name: String,
    role: String,
    ram_mb: f64,
    cpu_pct: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResourceSnapshot {
    total_ram_mb: f64,
    total_cpu_pct: f64,
    logical_cores: usize,
    process_count: usize,
    processes: Vec<ProcessMetric>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AudioAppInfo {
    pid: u32,
    exe: String,
    label: String,
    active: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct SystemAudioStatus {
    mode: String,
    target_pid: u32,
}

fn parse_invite_from_arg(arg: &str) -> Option<String> {
    let lower = arg.trim().to_lowercase();
    let rest = if lower.starts_with("cakmadc://") {
        &arg.trim()["cakmadc://".len()..]
    } else if lower.starts_with("çakmadc://") {
        &arg.trim()["çakmadc://".len()..]
    } else {
        return None;
    };
    let clean = rest.trim_matches('/');
    let parts: Vec<&str> = clean.split('/').filter(|s| !s.is_empty()).collect();
    let code = if parts.len() >= 2 && (parts[0].eq_ignore_ascii_case("davet") || parts[0].eq_ignore_ascii_case("invite")) {
        parts[1]
    } else if parts.len() == 1 {
        parts[0]
    } else {
        return None;
    };
    let safe: String = code.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(32).collect();
    if safe.len() >= 4 { Some(safe) } else { None }
}

fn find_invite_in_args() -> Option<String> {
    for arg in std::env::args().skip(1) {
        if let Some(code) = parse_invite_from_arg(&arg) {
            return Some(code);
        }
    }
    None
}

fn session_file_path() -> Result<PathBuf, String> {
    let base = std::env::var("LOCALAPPDATA")
        .or_else(|_| std::env::var("APPDATA"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    let dir = base.join("com.sesegel.desktop");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("session.dpapi"))
}

fn pc_backup_file_path() -> Result<PathBuf, String> {
    let base = std::env::var("LOCALAPPDATA")
        .or_else(|_| std::env::var("APPDATA"))
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    let dir = base.join("com.sesegel.desktop");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("pc-backup.json"))
}

#[cfg(windows)]
mod win_native {
    use super::{AudioAppInfo, ProcessMetric, ResourceSnapshot, SystemAudioStatus};
    use std::collections::{HashMap, HashSet};
    use std::ffi::c_void;
    use std::mem::{size_of, zeroed};
    use std::ptr::{null, null_mut};
    use std::time::Instant;

    const TH32CS_SNAPPROCESS: u32 = 0x0000_0002;
    const INVALID_HANDLE_VALUE: isize = -1;
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const PROCESS_SET_QUOTA: u32 = 0x0100;
    const PROCESS_SET_INFORMATION: u32 = 0x0200;
    const HIGH_PRIORITY_CLASS: u32 = 0x0000_0080;
    const ABOVE_NORMAL_PRIORITY_CLASS: u32 = 0x0000_8000;
    const NORMAL_PRIORITY_CLASS: u32 = 0x0000_0020;
    const PROCESS_POWER_THROTTLING: u32 = 4;
    const PROCESS_POWER_THROTTLING_CURRENT_VERSION: u32 = 1;
    const PROCESS_POWER_THROTTLING_EXECUTION_SPEED: u32 = 0x1;
    const PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION: u32 = 0x4;
    const PROCESS_VM_COUNTERS: u32 = 3;
    const PROCESS_COMMAND_LINE_INFORMATION: u32 = 60;
    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x01;
    const HKEY_CURRENT_USER: isize = -2147483647_i32 as isize;
    const KEY_WRITE: u32 = 0x20006;
    const REG_SZ: u32 = 1;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[repr(C)]
    struct ProcessEntry32W {
        dw_size: u32,
        cnt_usage: u32,
        th32_process_id: u32,
        th32_default_heap_id: usize,
        th32_module_id: u32,
        cnt_threads: u32,
        th32_parent_process_id: u32,
        pc_pri_class_base: i32,
        dw_flags: u32,
        sz_exe_file: [u16; 260],
    }

    #[repr(C)]
    struct FileTime {
        low: u32,
        high: u32,
    }

    #[repr(C)]
    struct VmCountersEx2 {
        peak_virtual_size: usize,
        virtual_size: usize,
        page_fault_count: u32,
        _pad0: u32,
        peak_working_set_size: usize,
        working_set_size: usize,
        quota_peak_paged_pool_usage: usize,
        quota_paged_pool_usage: usize,
        quota_peak_non_paged_pool_usage: usize,
        quota_non_paged_pool_usage: usize,
        pagefile_usage: usize,
        peak_pagefile_usage: usize,
        private_usage: usize,
        private_working_set_size: usize,
        shared_commit_usage: usize,
    }

    #[repr(C)]
    struct UnicodeString {
        length: u16,
        maximum_length: u16,
        _pad: u32,
        buffer: *const u16,
    }

    #[repr(C)]
    struct ProcessPowerThrottlingState {
        version: u32,
        control_mask: u32,
        state_mask: u32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> isize;
        fn SetProcessWorkingSetSize(h_process: isize, min: usize, max: usize) -> i32;
        fn SetPriorityClass(h_process: isize, dw_priority_class: u32) -> i32;
        fn SetProcessInformation(h_process: isize, info_class: u32, info: *const c_void, info_size: u32) -> i32;
        fn CreateToolhelp32Snapshot(dw_flags: u32, th32_process_id: u32) -> isize;
        fn Process32FirstW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn Process32NextW(h_snapshot: isize, lppe: *mut ProcessEntry32W) -> i32;
        fn OpenProcess(dw_desired_access: u32, b_inherit_handle: i32, dw_process_id: u32) -> isize;
        fn GetProcessTimes(h_process: isize, cr: *mut FileTime, ex: *mut FileTime, kr: *mut FileTime, us: *mut FileTime) -> i32;
        fn CloseHandle(h_object: isize) -> i32;
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    #[link(name = "ntdll")]
    extern "system" {
        fn NtQueryInformationProcess(h: isize, cls: u32, buf: *mut c_void, len: u32, ret_len: *mut u32) -> i32;
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            data_in: *const DataBlob,
            sz_data_descr: *const u16,
            optional_entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt_struct: *const c_void,
            dw_flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            optional_entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt_struct: *const c_void,
            dw_flags: u32,
            data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetAsyncKeyState(v_key: i32) -> i16;
    }

    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            lp_operation: *const u16,
            lp_file: *const u16,
            lp_parameters: *const u16,
            lp_directory: *const u16,
            n_show_cmd: i32,
        ) -> isize;
    }

    pub fn open_url_in_browser(url: &str) -> Result<(), String> {
        let op = to_wide("open");
        let target = to_wide(url);
        let ret = unsafe { ShellExecuteW(0, op.as_ptr(), target.as_ptr(), null(), null(), 1) };
        if ret > 32 {
            Ok(())
        } else {
            Err("Tarayıcı açılamadı".into())
        }
    }

    pub fn is_vk_down(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn RegCreateKeyExW(
            h_key: isize,
            lp_sub_key: *const u16,
            reserved: u32,
            lp_class: *const u16,
            dw_options: u32,
            sam_desired: u32,
            lp_security_attributes: *const c_void,
            phk_result: *mut isize,
            lpdw_disposition: *mut u32,
        ) -> i32;
        fn RegSetValueExW(
            h_key: isize,
            lp_value_name: *const u16,
            reserved: u32,
            dw_type: u32,
            lp_data: *const u8,
            cb_data: u32,
        ) -> i32;
        fn RegCloseKey(h_key: isize) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn dpapi_encrypt(plain: &[u8]) -> Result<Vec<u8>, String> {
        let mut copy = plain.to_vec();
        let in_blob = DataBlob { cb_data: copy.len() as u32, pb_data: copy.as_mut_ptr() };
        let mut out_blob = DataBlob { cb_data: 0, pb_data: null_mut() };
        let desc = to_wide("CakmaDC Session");
        let ok = unsafe {
            CryptProtectData(&in_blob, desc.as_ptr(), null(), null_mut(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out_blob)
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err("DPAPI şifreleme başarısız".into());
        }
        let result = unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize).to_vec() };
        unsafe { LocalFree(out_blob.pb_data as *mut c_void) };
        Ok(result)
    }

    pub fn dpapi_decrypt(cipher: &[u8]) -> Result<Vec<u8>, String> {
        let mut copy = cipher.to_vec();
        let in_blob = DataBlob { cb_data: copy.len() as u32, pb_data: copy.as_mut_ptr() };
        let mut out_blob = DataBlob { cb_data: 0, pb_data: null_mut() };
        let ok = unsafe {
            CryptUnprotectData(&in_blob, null_mut(), null(), null_mut(), null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out_blob)
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            return Err("DPAPI çözme başarısız".into());
        }
        let result = unsafe { std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize).to_vec() };
        unsafe { LocalFree(out_blob.pb_data as *mut c_void) };
        Ok(result)
    }

    fn register_single_scheme(scheme: &str, exe_path: &str) {
        let base_key = to_wide(&format!(r"Software\Classes\{scheme}"));
        let cmd_key = to_wide(&format!(r"Software\Classes\{scheme}\shell\open\command"));
        let mut hk: isize = 0;
        let mut disp: u32 = 0;
        unsafe {
            if RegCreateKeyExW(HKEY_CURRENT_USER, base_key.as_ptr(), 0, null(), 0, KEY_WRITE, null(), &mut hk, &mut disp) == 0 {
                let title = to_wide("URL:ÇakmaDC Davet Protokolü");
                let _ = RegSetValueExW(hk, null(), 0, REG_SZ, title.as_ptr() as *const u8, (title.len() * 2) as u32);
                let url_proto = to_wide("URL Protocol");
                let empty = to_wide("");
                let _ = RegSetValueExW(hk, url_proto.as_ptr(), 0, REG_SZ, empty.as_ptr() as *const u8, (empty.len() * 2) as u32);
                let _ = RegCloseKey(hk);
            }
            if RegCreateKeyExW(HKEY_CURRENT_USER, cmd_key.as_ptr(), 0, null(), 0, KEY_WRITE, null(), &mut hk, &mut disp) == 0 {
                let cmd = to_wide(&format!("\"{exe_path}\" \"%1\""));
                let _ = RegSetValueExW(hk, null(), 0, REG_SZ, cmd.as_ptr() as *const u8, (cmd.len() * 2) as u32);
                let _ = RegCloseKey(hk);
            }
        }
    }

    pub fn register_custom_protocols() {
        if let Ok(exe) = std::env::current_exe() {
            if let Some(s) = exe.to_str() {
                register_single_scheme("cakmadc", s);
                register_single_scheme("çakmadc", s);
            }
        }
    }

    pub fn detect_running_game() -> Option<String> {
        let games: &[(&str, &str)] = &[
            ("valorant-win64-shipping.exe", "VALORANT"),
            ("cs2.exe", "Counter-Strike 2"),
            ("league of legends.exe", "League of Legends"),
            ("gta5.exe", "Grand Theft Auto V"),
            ("gta5_enhanced.exe", "Grand Theft Auto V"),
            ("fivem_gtaprocess.exe", "FiveM"),
            ("rdr2.exe", "Red Dead Redemption 2"),
            ("minecraft.windows.exe", "Minecraft"),
            ("fortniteclient-win64-shipping.exe", "Fortnite"),
            ("r5apex.exe", "Apex Legends"),
            ("rainbowsix.exe", "Rainbow Six Siege"),
            ("rainbowsix_vulkan.exe", "Rainbow Six Siege"),
            ("eldenring.exe", "Elden Ring"),
            ("rustclient.exe", "Rust"),
            ("dota2.exe", "Dota 2"),
            ("overwatch.exe", "Overwatch 2"),
            ("rocketleague.exe", "Rocket League"),
            ("deadlock.exe", "Deadlock"),
            ("project8.exe", "Deadlock"),
            ("tslgame.exe", "PUBG"),
            ("cyberpunk2077.exe", "Cyberpunk 2077"),
            ("witcher3.exe", "The Witcher 3"),
            ("bg3.exe", "Baldur's Gate 3"),
            ("bg3_dx11.exe", "Baldur's Gate 3"),
            ("lethal company.exe", "Lethal Company"),
            ("phasmophobia.exe", "Phasmophobia"),
            ("eurotrucks2.exe", "Euro Truck Simulator 2"),
            ("amtrucks.exe", "American Truck Simulator"),
            ("fc26.exe", "EA SPORTS FC 26"),
            ("fc25.exe", "EA SPORTS FC 25"),
            ("fc24.exe", "EA SPORTS FC 24"),
            ("stardew valley.exe", "Stardew Valley"),
            ("terraria.exe", "Terraria"),
            ("bannerlord.exe", "Mount & Blade II: Bannerlord"),
            ("mb_warband.exe", "Mount & Blade: Warband"),
            ("left4dead2.exe", "Left 4 Dead 2"),
            ("gmod.exe", "Garry's Mod"),
            ("hl2.exe", "Half-Life 2"),
            ("palworld-win64-shipping.exe", "Palworld"),
            ("helldivers2.exe", "Helldivers 2"),
            ("marvel-win64-shipping.exe", "Marvel Rivals"),
            ("monsterhunterwilds.exe", "Monster Hunter Wilds"),
            ("repo.exe", "R.E.P.O."),
            ("schedule i.exe", "Schedule I"),
            ("among us.exe", "Among Us"),
            ("robloxplayerbeta.exe", "Roblox"),
            ("knightonLine.exe", "Knight Online"),
            ("knightonline.exe", "Knight Online"),
            ("metin2client.exe", "Metin2"),
            ("hoi4.exe", "Hearts of Iron IV"),
            ("eu4.exe", "Europa Universalis IV"),
            ("ck3.exe", "Crusader Kings III"),
            ("civilizationvi.exe", "Civilization VI"),
            ("civilizationvii.exe", "Civilization VII"),
            ("bf2042.exe", "Battlefield 2042"),
            ("bf1.exe", "Battlefield 1"),
            ("cod.exe", "Call of Duty"),
            ("destiny2.exe", "Destiny 2"),
            ("warframe.x64.exe", "Warframe"),
            ("pathofexile.exe", "Path of Exile"),
            ("pathofexilesteam.exe", "Path of Exile"),
            ("pathofexile2.exe", "Path of Exile 2"),
            ("diablo iv.exe", "Diablo IV"),
            ("wow.exe", "World of Warcraft"),
            ("seaofthieves.exe", "Sea of Thieves"),
            ("valheim.exe", "Valheim"),
            ("theforest.exe", "The Forest"),
            ("sonsoftheforest.exe", "Sons of the Forest"),
            ("deadbydaylight-win64-shipping.exe", "Dead by Daylight"),
            ("subnautica.exe", "Subnautica"),
            ("hades2.exe", "Hades II"),
            ("hollow_knight.exe", "Hollow Knight"),
            ("silksong.exe", "Hollow Knight: Silksong"),
        ];
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE || snap == 0 {
                return None;
            }
            let mut pe: ProcessEntry32W = zeroed();
            pe.dw_size = size_of::<ProcessEntry32W>() as u32;
            let mut found: Option<String> = None;
            if Process32FirstW(snap, &mut pe) != 0 {
                loop {
                    let end = pe.sz_exe_file.iter().position(|&c| c == 0).unwrap_or(pe.sz_exe_file.len());
                    let name_lower = String::from_utf16_lossy(&pe.sz_exe_file[..end]).to_ascii_lowercase();
                    for (exe, title) in games {
                        if name_lower == *exe {
                            found = Some((*title).to_string());
                            break;
                        }
                    }
                    if found.is_some() || Process32NextW(snap, &mut pe) == 0 {
                        break;
                    }
                }
            }
            CloseHandle(snap);
            found
        }
    }

    pub fn trim_working_set() {
        unsafe { let _ = SetProcessWorkingSetSize(GetCurrentProcess(), usize::MAX, usize::MAX); }
    }

    fn apply_handle_voice_qos(h: isize, active: bool, prio_override: Option<u32>) {
        if h == 0 { return; }
        unsafe {
            let throttle = ProcessPowerThrottlingState {
                version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
                control_mask: if active {
                    PROCESS_POWER_THROTTLING_EXECUTION_SPEED | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION
                } else {
                    PROCESS_POWER_THROTTLING_EXECUTION_SPEED
                },
                state_mask: 0,
            };
            let _ = SetProcessInformation(
                h,
                PROCESS_POWER_THROTTLING,
                &throttle as *const _ as *const c_void,
                size_of::<ProcessPowerThrottlingState>() as u32,
            );
            let prio = if active {
                prio_override.unwrap_or(ABOVE_NORMAL_PRIORITY_CLASS)
            } else {
                NORMAL_PRIORITY_CLASS
            };
            let _ = SetPriorityClass(h, prio);
        }
    }

    pub fn set_voice_tree_priority(active: bool) {
        unsafe { apply_handle_voice_qos(GetCurrentProcess(), active, None); }
        let self_pid = std::process::id();
        let mut all_procs: Vec<(u32, u32, String)> = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap != INVALID_HANDLE_VALUE && snap != 0 {
                let mut pe: ProcessEntry32W = zeroed();
                pe.dw_size = size_of::<ProcessEntry32W>() as u32;
                if Process32FirstW(snap, &mut pe) != 0 {
                    loop {
                        let end = pe.sz_exe_file.iter().position(|&c| c == 0).unwrap_or(pe.sz_exe_file.len());
                        all_procs.push((
                            pe.th32_process_id,
                            pe.th32_parent_process_id,
                            String::from_utf16_lossy(&pe.sz_exe_file[..end]),
                        ));
                        if Process32NextW(snap, &mut pe) == 0 { break; }
                    }
                }
                CloseHandle(snap);
            }
        }
        let mut tree: HashSet<u32> = HashSet::new();
        tree.insert(self_pid);
        let mut changed = true;
        while changed {
            changed = false;
            for (pid, ppid, name) in &all_procs {
                if tree.contains(ppid) && !tree.contains(pid) && is_own_child_exe(name) {
                    tree.insert(*pid);
                    changed = true;
                }
            }
        }
        for pid in tree {
            if pid == self_pid { continue; }
            let h = unsafe { OpenProcess(PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if h != 0 {
                let cmd = query_cmd_line(h).to_ascii_lowercase();
                let prio_override = if cmd.contains("audio.mojom.audioservice") || cmd.contains("network.mojom.networkservice") {
                    Some(HIGH_PRIORITY_CLASS)
                } else if cmd.contains("--type=gpu-process") {
                    Some(NORMAL_PRIORITY_CLASS)
                } else {
                    None
                };
                apply_handle_voice_qos(h, active, prio_override);
                unsafe { CloseHandle(h); }
            }
        }
    }

    fn is_own_child_exe(name: &str) -> bool {
        let lower = name.to_ascii_lowercase();
        lower == "msedgewebview2.exe"
            || lower.contains("cakmadc")
            || lower.contains("akmadc")
            || lower.contains("sesegel")
    }

    pub fn trim_tree_working_sets() {
        trim_working_set();
        let self_pid = std::process::id();
        let mut all_procs: Vec<(u32, u32, String)> = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap != INVALID_HANDLE_VALUE && snap != 0 {
                let mut pe: ProcessEntry32W = zeroed();
                pe.dw_size = size_of::<ProcessEntry32W>() as u32;
                if Process32FirstW(snap, &mut pe) != 0 {
                    loop {
                        let end = pe.sz_exe_file.iter().position(|&c| c == 0).unwrap_or(pe.sz_exe_file.len());
                        all_procs.push((
                            pe.th32_process_id,
                            pe.th32_parent_process_id,
                            String::from_utf16_lossy(&pe.sz_exe_file[..end]),
                        ));
                        if Process32NextW(snap, &mut pe) == 0 { break; }
                    }
                }
                CloseHandle(snap);
            }
        }
        let mut tree: HashSet<u32> = HashSet::new();
        tree.insert(self_pid);
        let mut changed = true;
        while changed {
            changed = false;
            for (pid, ppid, name) in &all_procs {
                if tree.contains(ppid) && !tree.contains(pid) && is_own_child_exe(name) {
                    tree.insert(*pid);
                    changed = true;
                }
            }
        }
        for pid in tree {
            if pid == self_pid { continue; }
            let h = unsafe { OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if h != 0 {
                unsafe {
                    let _ = SetProcessWorkingSetSize(h, usize::MAX, usize::MAX);
                    CloseHandle(h);
                }
            }
        }
    }

    fn ft_to_u64(ft: &FileTime) -> u64 { ((ft.high as u64) << 32) | (ft.low as u64) }

    fn query_cmd_line(h: isize) -> String {
        let mut buf = vec![0u8; 8192];
        let mut ret_len: u32 = 0;
        let status = unsafe {
            NtQueryInformationProcess(h, PROCESS_COMMAND_LINE_INFORMATION, buf.as_mut_ptr() as *mut c_void, buf.len() as u32, &mut ret_len)
        };
        if status != 0 { return String::new(); }
        let us = unsafe { &*(buf.as_ptr() as *const UnicodeString) };
        if us.buffer.is_null() || us.length == 0 { return String::new(); }
        let slice = unsafe { std::slice::from_raw_parts(us.buffer, (us.length / 2) as usize) };
        String::from_utf16_lossy(slice)
    }

    fn classify_role(pid: u32, self_pid: u32, name: &str, cmd: &str) -> String {
        if pid == self_pid { return "ÇakmaDC (Ana Süreç)".into(); }
        let lower = cmd.to_lowercase();
        if lower.contains("--type=renderer") { "WebView2: Arayüz (Renderer)".into() }
        else if lower.contains("--type=gpu-process") { "WebView2: GPU İşlemi".into() }
        else if lower.contains("audio.mojom.audioservice") { "WebView2: Ses Servisi".into() }
        else if lower.contains("network.mojom.networkservice") { "WebView2: Ağ Servisi".into() }
        else if lower.contains("storage.mojom.storageservice") { "WebView2: Depolama Servisi".into() }
        else if lower.contains("video_capture.mojom.videocaptureservice") { "WebView2: Video Servisi".into() }
        else if lower.contains("--type=crashpad-handler") { "WebView2: Hata Yakalayıcı".into() }
        else if lower.contains("--type=utility") { "WebView2: Yardımcı Süreç".into() }
        else if name.to_lowercase().contains("msedgewebview2") { "WebView2: Manager".into() }
        else { name.to_string() }
    }

    #[windows::core::implement(
        windows::Win32::Media::Audio::IActivateAudioInterfaceCompletionHandler,
        windows::Win32::System::Com::IAgileObject
    )]
    struct LoopbackActivationHandler {
        state: std::sync::Arc<(
            std::sync::Mutex<Option<windows::core::Result<windows::Win32::Media::Audio::IAudioClient>>>,
            std::sync::Condvar,
        )>,
    }

    impl windows::Win32::System::Com::IAgileObject_Impl for LoopbackActivationHandler_Impl {}

    impl windows::Win32::Media::Audio::IActivateAudioInterfaceCompletionHandler_Impl
        for LoopbackActivationHandler_Impl
    {
        fn ActivateCompleted(
            &self,
            activateoperation: windows::core::Ref<
                windows::Win32::Media::Audio::IActivateAudioInterfaceAsyncOperation,
            >,
        ) -> windows::core::Result<()> {
            use windows::core::Interface;
            use windows::Win32::Media::Audio::IAudioClient;

            let res: windows::core::Result<IAudioClient> = (|| unsafe {
                let op = activateoperation.ok()?;
                let mut hr = windows::core::HRESULT(0);
                let mut unk: Option<windows::core::IUnknown> = None;
                op.GetActivateResult(&mut hr, &mut unk)?;
                hr.ok()?;
                let unk = unk.ok_or_else(|| windows::core::Error::from(windows::Win32::Foundation::E_POINTER))?;
                unk.cast::<IAudioClient>()
            })();

            let (lock, cvar) = &*self.state;
            if let Ok(mut guard) = lock.lock() {
                *guard = Some(res);
                cvar.notify_all();
            }
            Ok(())
        }
    }

    struct ScopedCom(bool);
    impl ScopedCom {
        unsafe fn init() -> Self {
            use windows::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
            let hr = CoInitializeEx(None, COINIT_MULTITHREADED);
            // S_OK or S_FALSE: we initialized COM on this thread and must CoUninitialize.
            // RPC_E_CHANGED_MODE: COM is already initialized (e.g. STA) — usable, do not uninit.
            Self(hr.is_ok())
        }
    }
    impl Drop for ScopedCom {
        fn drop(&mut self) {
            if self.0 {
                unsafe {
                    windows::Win32::System::Com::CoUninitialize();
                }
            }
        }
    }

    fn collect_own_process_tree() -> (HashSet<u32>, Vec<(u32, u32, String)>) {
        let self_pid = std::process::id();
        let mut all_procs: Vec<(u32, u32, String)> = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap != INVALID_HANDLE_VALUE && snap != 0 {
                let mut pe: ProcessEntry32W = zeroed();
                pe.dw_size = size_of::<ProcessEntry32W>() as u32;
                if Process32FirstW(snap, &mut pe) != 0 {
                    loop {
                        let end = pe.sz_exe_file.iter().position(|&c| c == 0).unwrap_or(pe.sz_exe_file.len());
                        all_procs.push((
                            pe.th32_process_id,
                            pe.th32_parent_process_id,
                            String::from_utf16_lossy(&pe.sz_exe_file[..end]),
                        ));
                        if Process32NextW(snap, &mut pe) == 0 {
                            break;
                        }
                    }
                }
                CloseHandle(snap);
            }
        }
        let mut tree: HashSet<u32> = HashSet::new();
        tree.insert(self_pid);
        let mut changed = true;
        while changed {
            changed = false;
            for (pid, ppid, name) in &all_procs {
                if tree.contains(ppid) && !tree.contains(pid) && is_own_child_exe(name) {
                    tree.insert(*pid);
                    changed = true;
                }
            }
        }
        (tree, all_procs)
    }

    /// Enumerates non-expired render audio sessions on the default console endpoint.
    /// Returns `(pid, is_active)` pairs directly from Windows `IAudioSessionManager2`.
    unsafe fn enumerate_render_sessions() -> Vec<(u32, bool)> {
        use windows::core::Interface;
        use windows::Win32::Foundation::S_OK;
        use windows::Win32::Media::Audio::{
            eConsole, eRender, AudioSessionStateActive, AudioSessionStateExpired,
            IAudioSessionControl2, IAudioSessionManager2, IMMDeviceEnumerator, MMDeviceEnumerator,
        };
        use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};

        let mut out = Vec::new();
        let Ok(enumerator) = CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL) else {
            return out;
        };
        let Ok(device) = enumerator.GetDefaultAudioEndpoint(eRender, eConsole) else {
            return out;
        };
        let Ok(mgr) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
            return out;
        };
        let Ok(sessions) = mgr.GetSessionEnumerator() else {
            return out;
        };
        let count = sessions.GetCount().unwrap_or(0);
        for i in 0..count {
            let Ok(ctrl) = sessions.GetSession(i) else { continue };
            let state = ctrl.GetState().unwrap_or(AudioSessionStateExpired);
            if state == AudioSessionStateExpired {
                continue;
            }
            let Ok(ctrl2) = ctrl.cast::<IAudioSessionControl2>() else { continue };
            if ctrl2.IsSystemSoundsSession() == S_OK {
                continue;
            }
            let pid = ctrl2.GetProcessId().unwrap_or(0);
            if pid == 0 {
                continue;
            }
            out.push((pid, state == AudioSessionStateActive));
        }
        out
    }

    /// Finds the exact WebView2 `audio.mojom.AudioService` PID that plays CakmaDC's voice chat.
    /// Targeting this PID directly with `PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE`
    /// prevents Windows 11 AppContainer sandbox boundaries from leaking voice back into screen audio.
    /// Returns `(pid, is_exact_audio_service)`.
    pub(crate) fn find_own_audio_service_pid() -> (u32, bool) {
        let self_pid = std::process::id();
        let (own_tree, all_procs) = collect_own_process_tree();

        let mut manager_pid: Option<u32> = None;
        for (pid, ppid, name) in &all_procs {
            if *pid == self_pid || !own_tree.contains(pid) {
                continue;
            }
            let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, *pid) };
            if h == 0 {
                continue;
            }
            let cmd = query_cmd_line(h).to_ascii_lowercase();
            unsafe { CloseHandle(h); }
            if cmd.contains("audio.mojom.audioservice") {
                return (*pid, true);
            }
            if *ppid == self_pid
                && name.eq_ignore_ascii_case("msedgewebview2.exe")
                && !cmd.contains("--type=")
            {
                manager_pid = Some(*pid);
            }
        }

        // Fallback: inspect live WASAPI audio sessions for any PID inside our process tree.
        let sessions = unsafe {
            let _com = ScopedCom::init();
            enumerate_render_sessions()
        };
        let mut inactive_match: Option<u32> = None;
        for (spid, active) in sessions {
            if own_tree.contains(&spid) {
                if active {
                    return (spid, true);
                }
                if inactive_match.is_none() {
                    inactive_match = Some(spid);
                }
            }
        }
        if let Some(pid) = inactive_match {
            return (pid, true);
        }

        if let Some(mpid) = manager_pid {
            return (mpid, false);
        }
        (self_pid, false)
    }

    fn friendly_audio_app_label(exe: &str) -> String {
        let lower = exe.to_ascii_lowercase();
        let known: &[(&str, &str)] = &[
            ("cs2.exe", "Counter-Strike 2"),
            ("csgo.exe", "CS:GO"),
            ("valorant-win64-shipping.exe", "VALORANT"),
            ("league of legends.exe", "League of Legends"),
            ("leagueclientux.exe", "League of Legends"),
            ("pathofexile.exe", "Path of Exile"),
            ("pathofexilesteam.exe", "Path of Exile"),
            ("pathofexile2.exe", "Path of Exile 2"),
            ("pathofexile2steam.exe", "Path of Exile 2"),
            ("gta5.exe", "Grand Theft Auto V"),
            ("gta5_enhanced.exe", "Grand Theft Auto V"),
            ("fivem_gtaprocess.exe", "FiveM"),
            ("rdr2.exe", "Red Dead Redemption 2"),
            ("fortniteclient-win64-shipping.exe", "Fortnite"),
            ("r5apex.exe", "Apex Legends"),
            ("dota2.exe", "Dota 2"),
            ("rustclient.exe", "Rust"),
            ("overwatch.exe", "Overwatch 2"),
            ("rocketleague.exe", "Rocket League"),
            ("tslgame.exe", "PUBG"),
            ("eldenring.exe", "Elden Ring"),
            ("cyberpunk2077.exe", "Cyberpunk 2077"),
            ("bg3.exe", "Baldur's Gate 3"),
            ("bg3_dx11.exe", "Baldur's Gate 3"),
            ("minecraft.windows.exe", "Minecraft"),
            ("javaw.exe", "Minecraft / Java"),
            ("robloxplayerbeta.exe", "Roblox"),
            ("chrome.exe", "Google Chrome"),
            ("brave.exe", "Brave"),
            ("msedge.exe", "Microsoft Edge"),
            ("opera.exe", "Opera"),
            ("opera_gx.exe", "Opera GX"),
            ("firefox.exe", "Firefox"),
            ("spotify.exe", "Spotify"),
            ("vlc.exe", "VLC Media Player"),
            ("mpc-hc64.exe", "MPC-HC"),
            ("mpv.exe", "mpv"),
            ("discord.exe", "Discord"),
            ("steam.exe", "Steam"),
            ("steamwebhelper.exe", "Steam"),
            ("obs64.exe", "OBS Studio"),
        ];
        for (k, label) in known {
            if lower == *k {
                return (*label).to_string();
            }
        }
        let stem = exe
            .strip_suffix(".exe")
            .or_else(|| exe.strip_suffix(".EXE"))
            .unwrap_or(exe)
            .replace('_', " ");
        let mut chars = stem.chars();
        match chars.next() {
            Some(first) => format!("{}{}", first.to_uppercase(), chars.as_str()),
            None => exe.to_string(),
        }
    }

    pub fn list_audio_apps() -> Vec<AudioAppInfo> {
        let (own_tree, all_procs) = collect_own_process_tree();
        let mut pid_to_exe: HashMap<u32, String> = HashMap::with_capacity(all_procs.len());
        for (pid, _, name) in all_procs {
            pid_to_exe.insert(pid, name);
        }

        let sessions = unsafe {
            let _com = ScopedCom::init();
            enumerate_render_sessions()
        };

        let mut by_label: HashMap<String, AudioAppInfo> = HashMap::new();
        for (pid, active) in sessions {
            if pid == 0 || own_tree.contains(&pid) {
                continue;
            }
            let Some(exe) = pid_to_exe.get(&pid) else { continue };
            let lower = exe.to_ascii_lowercase();
            if lower == "audiodg.exe"
                || lower == "svchost.exe"
                || lower == "system"
                || lower == "registry"
                || lower == "idle"
            {
                continue;
            }
            if lower == "msedgewebview2.exe" {
                let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
                if h != 0 {
                    let cmd = query_cmd_line(h).to_ascii_lowercase();
                    unsafe { CloseHandle(h); }
                    if cmd.contains("sesegel") || cmd.contains("cakmadc") {
                        continue;
                    }
                }
            }
            let label = friendly_audio_app_label(exe);
            let key = label.to_ascii_lowercase();
            let entry = AudioAppInfo {
                pid,
                exe: exe.clone(),
                label,
                active,
            };
            match by_label.get(&key) {
                Some(prev) if prev.active && !entry.active => {}
                _ => {
                    by_label.insert(key, entry);
                }
            }
        }

        let mut list: Vec<AudioAppInfo> = by_label.into_values().collect();
        list.sort_by(|a, b| {
            b.active
                .cmp(&a.active)
                .then_with(|| a.label.to_ascii_lowercase().cmp(&b.label.to_ascii_lowercase()))
        });
        list
    }

    /// Windows 10 20348+ / Windows 11 WASAPI Process Loopback:
    /// - `include_mode == false`: Captures all desktop/game/browser audio EXCEPT `target_pid` (our WebView2 AudioService),
    ///   so voice chat peers watching the stream never hear their own voice echoed back.
    /// - `include_mode == true`: Captures ONLY `target_pid` and its child processes (Discord/MicUp Per-App Audio).
    pub(crate) unsafe fn activate_process_loopback(
        target_pid: u32,
        include_mode: bool,
    ) -> Result<(windows::Win32::Media::Audio::IAudioClient, usize, u32, u16, bool), String> {
        use std::mem::{size_of, ManuallyDrop};
        use std::sync::{Arc, Condvar, Mutex};
        use std::time::Duration;
        use windows::core::Interface;
        use windows::Win32::Media::Audio::{
            ActivateAudioInterfaceAsync, IActivateAudioInterfaceCompletionHandler, IAudioClient,
            AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
            AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
            AUDIOCLIENT_ACTIVATION_PARAMS, AUDIOCLIENT_ACTIVATION_PARAMS_0,
            AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK, AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS,
            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE,
            PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, WAVEFORMATEX, WAVE_FORMAT_PCM,
        };
        use windows::Win32::System::Com::StructuredStorage::{
            PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0,
        };
        use windows::Win32::System::Com::BLOB;
        use windows::Win32::System::Variant::VT_BLOB;

        let loopback_mode = if include_mode {
            PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
        } else {
            PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE
        };

        let mut act_params = AUDIOCLIENT_ACTIVATION_PARAMS {
            ActivationType: AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            Anonymous: AUDIOCLIENT_ACTIVATION_PARAMS_0 {
                ProcessLoopbackParams: AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS {
                    TargetProcessId: target_pid,
                    ProcessLoopbackMode: loopback_mode,
                },
            },
        };

        // ManuallyDrop prevents PropVariantClear from attempting CoTaskMemFree on stack memory.
        let prop_var = ManuallyDrop::new(PROPVARIANT {
            Anonymous: PROPVARIANT_0 {
                Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                    vt: VT_BLOB,
                    wReserved1: 0,
                    wReserved2: 0,
                    wReserved3: 0,
                    Anonymous: PROPVARIANT_0_0_0 {
                        blob: BLOB {
                            cbSize: size_of::<AUDIOCLIENT_ACTIVATION_PARAMS>() as u32,
                            pBlobData: &mut act_params as *mut AUDIOCLIENT_ACTIVATION_PARAMS as *mut u8,
                        },
                    },
                }),
            },
        });

        let state = Arc::new((Mutex::new(None), Condvar::new()));
        let handler: IActivateAudioInterfaceCompletionHandler = LoopbackActivationHandler {
            state: state.clone(),
        }
        .into();

        let _async_op = ActivateAudioInterfaceAsync(
            VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
            &IAudioClient::IID,
            Some(&*prop_var as *const PROPVARIANT),
            &handler,
        )
        .map_err(|e| format!("Process loopback başlatılamadı: {e}"))?;

        let (lock, cvar) = &*state;
        let mut guard = lock.lock().map_err(|_| "Process loopback kilit hatası".to_string())?;
        let wait_res = cvar
            .wait_timeout_while(guard, Duration::from_secs(3), |slot| slot.is_none())
            .map_err(|_| "Process loopback bekleme hatası".to_string())?;
        guard = wait_res.0;
        let audio_client = guard
            .take()
            .ok_or_else(|| "Process loopback zaman aşımı".to_string())?
            .map_err(|e| format!("Process loopback aktivasyon hatası: {e}"))?;

        // VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK does not implement GetMixFormat();
        // initialize directly with 48kHz 16-bit stereo PCM.
        let channels: u16 = 2;
        let src_rate: u32 = 48_000;
        let bits: u16 = 16;
        let block_align: u16 = channels * (bits / 8);
        let wf = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_PCM as u16,
            nChannels: channels,
            nSamplesPerSec: src_rate,
            nAvgBytesPerSec: src_rate * (block_align as u32),
            nBlockAlign: block_align,
            wBitsPerSample: bits,
            cbSize: 0,
        };

        let init_plain = audio_client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            400_000, // 40ms
            0,
            &wf,
            None,
        );
        if init_plain.is_err() {
            audio_client
                .Initialize(
                    AUDCLNT_SHAREMODE_SHARED,
                    AUDCLNT_STREAMFLAGS_LOOPBACK
                        | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                        | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                    400_000,
                    0,
                    &wf,
                    None,
                )
                .map_err(|e| format!("Process loopback Initialize hatası: {e}"))?;
        }

        Ok((audio_client, channels as usize, src_rate, bits, false))
    }

    unsafe fn activate_legacy_loopback(
    ) -> Result<(windows::Win32::Media::Audio::IAudioClient, usize, u32, u16, bool), String> {
        use windows::Win32::Media::Audio::{
            eConsole, eRender, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator,
            AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX,
            WAVEFORMATEXTENSIBLE,
        };
        use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL};

        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .map_err(|e| format!("WASAPI enumerator hatası: {e}"))?;
        let device = enumerator
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|e| format!("Varsayılan ses aygıtı bulunamadı: {e}"))?;
        let client: IAudioClient = device
            .Activate(CLSCTX_ALL, None)
            .map_err(|e| format!("IAudioClient başlatılamadı: {e}"))?;

        let mix_ptr: *mut WAVEFORMATEX = client
            .GetMixFormat()
            .map_err(|e| format!("Ses formatı okunamadı: {e}"))?;
        if mix_ptr.is_null() {
            return Err("Ses formatı boş döndü".into());
        }

        let wf = std::ptr::read_unaligned(mix_ptr);
        let ch = (wf.nChannels as usize).max(1);
        let sr = (wf.nSamplesPerSec as u32).max(8000);
        let b = wf.wBitsPerSample;
        let mut flt = wf.wFormatTag == 3;
        if wf.wFormatTag == 0xFFFE && wf.cbSize >= 22 {
            let ext = std::ptr::read_unaligned(mix_ptr as *const WAVEFORMATEXTENSIBLE);
            if ext.SubFormat.data1 == 3 {
                flt = true;
            }
        }

        let init_res = client.Initialize(
            AUDCLNT_SHAREMODE_SHARED,
            AUDCLNT_STREAMFLAGS_LOOPBACK,
            400_000, // 40ms
            0,
            mix_ptr,
            None,
        );
        CoTaskMemFree(Some(mix_ptr as *const c_void));
        init_res.map_err(|e| format!("WASAPI Loopback başlatılamadı: {e}"))?;
        Ok((client, ch, sr, b, flt))
    }

    pub fn run_wasapi_loopback(
        app: tauri::AppHandle,
        running: std::sync::Arc<std::sync::atomic::AtomicBool>,
        target_pid: Option<u32>,
    ) -> Result<(), String> {
        use std::sync::atomic::Ordering;
        use tauri::Emitter;
        use windows::Win32::Media::Audio::IAudioCaptureClient;

        unsafe {
            let _com_guard = ScopedCom::init();

            // 1) If user selected a specific app (Discord/MicUp Per-App Audio), INCLUDE only that PID.
            // 2) Otherwise EXCLUDE our exact WebView2 `audio.mojom.AudioService` PID so friends never hear echo.
            // 3) Only on legacy Windows 10 (< 20348) fall back to standard endpoint loopback.
            let mode: &'static str;
            let mut active_target_pid: u32;
            let mut exact_audio_svc: bool;

            let (mut audio_client, mut channels, mut src_rate, mut bits, mut is_float) =
                if let Some(app_pid) = target_pid.filter(|&p| p > 0) {
                    match activate_process_loopback(app_pid, true) {
                        Ok(res) => {
                            mode = "include";
                            active_target_pid = app_pid;
                            exact_audio_svc = true;
                            res
                        }
                        Err(_) => {
                            let (excl_pid, exact) = find_own_audio_service_pid();
                            match activate_process_loopback(excl_pid, false) {
                                Ok(res) => {
                                    mode = "exclude";
                                    active_target_pid = excl_pid;
                                    exact_audio_svc = exact;
                                    res
                                }
                                Err(_) => {
                                    mode = "legacy";
                                    active_target_pid = 0;
                                    exact_audio_svc = false;
                                    activate_legacy_loopback()?
                                }
                            }
                        }
                    }
                } else {
                    let (excl_pid, exact) = find_own_audio_service_pid();
                    match activate_process_loopback(excl_pid, false) {
                        Ok(res) => {
                            mode = "exclude";
                            active_target_pid = excl_pid;
                            exact_audio_svc = exact;
                            res
                        }
                        Err(_) => {
                            mode = "legacy";
                            active_target_pid = 0;
                            exact_audio_svc = false;
                            activate_legacy_loopback()?
                        }
                    }
                };

            let mut capture: IAudioCaptureClient = audio_client
                .GetService()
                .map_err(|e| format!("IAudioCaptureClient alınamadı: {e}"))?;
            audio_client
                .Start()
                .map_err(|e| format!("WASAPI ses akışı başlatılamadı: {e}"))?;

            let _ = app.emit(
                "system-audio-status",
                SystemAudioStatus {
                    mode: mode.to_string(),
                    target_pid: active_target_pid,
                },
            );

            const TARGET_RATE: u32 = 24_000;
            const FRAME_SAMPLES: usize = 960; // 40ms @ 24kHz
            let mut step = src_rate as f64 / TARGET_RATE as f64;
            let mut frac: f64 = 0.0;
            let mut prev_sample: f32 = 0.0;
            let mut out_buf: Vec<i16> = Vec::with_capacity(FRAME_SAMPLES);
            let mut frame_peak: f32 = 0.0;
            let mut hang_frames: u32 = 0;
            let mut was_sending = false;
            let mut mono_buf: Vec<f32> = Vec::with_capacity(2048);
            let mut recheck_ticks: u32 = 0;

            while running.load(Ordering::Relaxed) {
                // In exclude mode, re-verify WebView2's AudioService PID every ~2s so if it spawns
                // lazily or restarts after capture began, we seamlessly hot-rebind without echo.
                if mode == "exclude" {
                    recheck_ticks = recheck_ticks.wrapping_add(1);
                    if recheck_ticks >= 200 {
                        recheck_ticks = 0;
                        let (cur_pid, cur_exact) = find_own_audio_service_pid();
                        if cur_exact && (cur_pid != active_target_pid || !exact_audio_svc) {
                            if let Ok((nc, nch, nsr, nb, nflt)) = activate_process_loopback(cur_pid, false) {
                                if let Ok(ncap) = nc.GetService::<IAudioCaptureClient>() {
                                    if nc.Start().is_ok() {
                                        let _ = audio_client.Stop();
                                        audio_client = nc;
                                        capture = ncap;
                                        channels = nch;
                                        src_rate = nsr;
                                        bits = nb;
                                        is_float = nflt;
                                        step = src_rate as f64 / TARGET_RATE as f64;
                                        frac = 0.0;
                                        prev_sample = 0.0;
                                        out_buf.clear();
                                        active_target_pid = cur_pid;
                                        exact_audio_svc = true;
                                        let _ = app.emit(
                                            "system-audio-status",
                                            SystemAudioStatus {
                                                mode: mode.to_string(),
                                                target_pid: active_target_pid,
                                            },
                                        );
                                    }
                                }
                            }
                        }
                    }
                }

                let mut pkt_len = match capture.GetNextPacketSize() {
                    Ok(n) => n,
                    Err(_) => break,
                };
                while pkt_len > 0 && running.load(Ordering::Relaxed) {
                    let mut data_ptr = std::ptr::null_mut();
                    let mut num_frames = 0u32;
                    let mut flags = 0u32;
                    if capture.GetBuffer(&mut data_ptr, &mut num_frames, &mut flags, None, None).is_err() {
                        break;
                    }
                    let nf = num_frames as usize;
                    mono_buf.clear();
                    if nf > 0 {
                        let is_silent = (flags & 0x2) != 0 || data_ptr.is_null();
                        if is_silent {
                            mono_buf.resize(nf, 0.0);
                        } else if is_float && bits == 32 {
                            let fslice = std::slice::from_raw_parts(data_ptr as *const f32, nf * channels);
                            for f in 0..nf {
                                let mut acc = 0.0f32;
                                for c in 0..channels {
                                    acc += fslice[f * channels + c];
                                }
                                mono_buf.push(acc / channels as f32);
                            }
                        } else if bits == 16 {
                            let islice = std::slice::from_raw_parts(data_ptr as *const i16, nf * channels);
                            for f in 0..nf {
                                let mut acc = 0.0f32;
                                for c in 0..channels {
                                    acc += islice[f * channels + c] as f32 / 32768.0;
                                }
                                mono_buf.push(acc / channels as f32);
                            }
                        } else {
                            mono_buf.resize(nf, 0.0);
                        }
                    }
                    let _ = capture.ReleaseBuffer(num_frames);

                    // Resample mono_buf (src_rate) -> TARGET_RATE (24kHz) with linear interpolation
                    let len = mono_buf.len();
                    if len > 0 {
                        let mut pos = frac;
                        while (pos as usize) < len {
                            let idx = pos as usize;
                            let t = (pos - idx as f64) as f32;
                            let s0 = if idx == 0 { prev_sample } else { mono_buf[idx - 1] };
                            let s1 = mono_buf[idx];
                            let mut val = s0 + (s1 - s0) * t;
                            let a = val.abs();
                            if a > frame_peak { frame_peak = a; }
                            if val > 0.96 || val < -0.96 { val = val.tanh(); }
                            out_buf.push((val * 32767.0) as i16);
                            if out_buf.len() >= FRAME_SAMPLES {
                                let peak = frame_peak;
                                frame_peak = 0.0;
                                if peak >= 0.00015 {
                                    hang_frames = 12;
                                } else if hang_frames > 0 {
                                    hang_frames -= 1;
                                } else {
                                    was_sending = false;
                                    out_buf.clear();
                                    pos += step;
                                    continue;
                                }
                                let is_start = !was_sending;
                                let is_end = hang_frames == 0;
                                was_sending = !is_end;
                                let fade = 32usize.min(out_buf.len());
                                if is_start {
                                    for i in 0..fade {
                                        out_buf[i] = ((out_buf[i] as f32) * (i as f32 / fade as f32)) as i16;
                                    }
                                }
                                if is_end {
                                    let n = out_buf.len();
                                    for i in 0..fade {
                                        out_buf[n - 1 - i] = ((out_buf[n - 1 - i] as f32) * (i as f32 / fade as f32)) as i16;
                                    }
                                }
                                let mut frame = Vec::with_capacity(8 + FRAME_SAMPLES * 2);
                                frame.extend_from_slice(b"CDS1");
                                frame.extend_from_slice(&TARGET_RATE.to_le_bytes());
                                for &s in &out_buf {
                                    frame.extend_from_slice(&s.to_le_bytes());
                                }
                                out_buf.clear();
                                let b64 = super::b64_encode(&frame);
                                let _ = app.emit("system-audio-frame", b64);
                            }
                            pos += step;
                        }
                        frac = pos - len as f64;
                        prev_sample = mono_buf[len - 1];
                    }

                    pkt_len = match capture.GetNextPacketSize() {
                        Ok(n) => n,
                        Err(_) => 0,
                    };
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            let _ = audio_client.Stop();
        }
        Ok(())
    }

    pub fn collect_snapshot(prev_cpu: &mut HashMap<u32, (u64, Instant)>) -> ResourceSnapshot {
        let self_pid = std::process::id();
        let logical_cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1);
        let mut all_procs: Vec<(u32, u32, String)> = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap != INVALID_HANDLE_VALUE && snap != 0 {
                let mut pe: ProcessEntry32W = zeroed();
                pe.dw_size = size_of::<ProcessEntry32W>() as u32;
                if Process32FirstW(snap, &mut pe) != 0 {
                    loop {
                        let end = pe.sz_exe_file.iter().position(|&c| c == 0).unwrap_or(pe.sz_exe_file.len());
                        all_procs.push((pe.th32_process_id, pe.th32_parent_process_id, String::from_utf16_lossy(&pe.sz_exe_file[..end])));
                        if Process32NextW(snap, &mut pe) == 0 { break; }
                    }
                }
                CloseHandle(snap);
            }
        }
        let mut tree_pids: HashSet<u32> = HashSet::new();
        tree_pids.insert(self_pid);
        let mut changed = true;
        while changed {
            changed = false;
            for (pid, ppid, name) in &all_procs {
                if tree_pids.contains(ppid) && !tree_pids.contains(pid) && is_own_child_exe(name) {
                    tree_pids.insert(*pid);
                    changed = true;
                }
            }
        }
        let now = Instant::now();
        let mut metrics: Vec<ProcessMetric> = Vec::new();
        let mut total_ram_bytes: u64 = 0;
        let mut total_cpu_pct: f64 = 0.0;
        for (pid, _, name) in all_procs.into_iter().filter(|(pid, _, _)| tree_pids.contains(pid)) {
            let h = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if h == 0 { continue; }
            let mut vm: VmCountersEx2 = unsafe { zeroed() };
            let mut ret_len: u32 = 0;
            let vm_ok = unsafe {
                NtQueryInformationProcess(h, PROCESS_VM_COUNTERS, &mut vm as *mut VmCountersEx2 as *mut c_void, size_of::<VmCountersEx2>() as u32, &mut ret_len) == 0
            };
            let pws_bytes = if vm_ok { vm.private_working_set_size as u64 } else { 0 };
            total_ram_bytes += pws_bytes;

            let mut cr: FileTime = unsafe { zeroed() };
            let mut ex: FileTime = unsafe { zeroed() };
            let mut kr: FileTime = unsafe { zeroed() };
            let mut us: FileTime = unsafe { zeroed() };
            let mut cpu_pct = 0.0;
            if unsafe { GetProcessTimes(h, &mut cr, &mut ex, &mut kr, &mut us) != 0 } {
                let cpu_100ns = ft_to_u64(&kr).saturating_add(ft_to_u64(&us));
                if let Some((prev_100ns, prev_ts)) = prev_cpu.get(&pid) {
                    let dt = now.duration_since(*prev_ts).as_secs_f64();
                    if dt > 0.05 {
                        let dcpu_secs = cpu_100ns.saturating_sub(*prev_100ns) as f64 / 10_000_000.0;
                        cpu_pct = ((dcpu_secs / (dt * logical_cores as f64)) * 100.0).clamp(0.0, 100.0);
                    }
                }
                prev_cpu.insert(pid, (cpu_100ns, now));
            }
            total_cpu_pct += cpu_pct;
            let cmd = query_cmd_line(h);
            let role = classify_role(pid, self_pid, &name, &cmd);
            unsafe { CloseHandle(h) };
            metrics.push(ProcessMetric {
                pid, name, role,
                ram_mb: ((pws_bytes as f64 / 1_048_576.0) * 10.0).round() / 10.0,
                cpu_pct: (cpu_pct * 10.0).round() / 10.0,
            });
        }
        prev_cpu.retain(|pid, _| tree_pids.contains(pid));
        metrics.sort_by(|a, b| b.ram_mb.partial_cmp(&a.ram_mb).unwrap_or(std::cmp::Ordering::Equal));
        ResourceSnapshot {
            total_ram_mb: ((total_ram_bytes as f64 / 1_048_576.0) * 10.0).round() / 10.0,
            total_cpu_pct: (total_cpu_pct.clamp(0.0, 100.0) * 10.0).round() / 10.0,
            logical_cores,
            process_count: metrics.len(),
            processes: metrics,
        }
    }
}

#[cfg(not(windows))]
mod win_native {
    use super::ResourceSnapshot;
    use std::collections::HashMap;
    use std::time::Instant;
    pub fn dpapi_encrypt(plain: &[u8]) -> Result<Vec<u8>, String> { Ok(plain.to_vec()) }
    pub fn dpapi_decrypt(cipher: &[u8]) -> Result<Vec<u8>, String> { Ok(cipher.to_vec()) }
    pub fn is_vk_down(_vk: i32) -> bool { false }
    pub fn open_url_in_browser(_url: &str) -> Result<(), String> { Err("Desteklenmiyor".into()) }
    pub fn run_wasapi_loopback(_app: tauri::AppHandle, _running: std::sync::Arc<std::sync::atomic::AtomicBool>, _target_pid: Option<u32>) -> Result<(), String> {
        Err("WASAPI sadece Windows üzerinde desteklenir".into())
    }
    pub fn list_audio_apps() -> Vec<super::AudioAppInfo> { vec![] }
    pub fn register_custom_protocols() {}
    pub fn detect_running_game() -> Option<String> { None }
    pub fn trim_working_set() {}
    pub fn trim_tree_working_sets() {}
    pub fn set_voice_tree_priority(_active: bool) {}
    pub fn collect_snapshot(_prev: &mut HashMap<u32, (u64, Instant)>) -> ResourceSnapshot {
        ResourceSnapshot { total_ram_mb: 0.0, total_cpu_pct: 0.0, logical_cores: 1, process_count: 0, processes: vec![] }
    }
}

fn bring_to_front(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_always_on_top(true);
        let _ = w.set_focus();
        let _ = w.set_always_on_top(false);
        let _ = app.emit("window-visibility", true);
    }
}

fn schedule_tray_trim(in_voice: Arc<AtomicBool>) {
    if in_voice.load(Ordering::Relaxed) {
        return;
    }
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(350));
        if !in_voice.load(Ordering::Relaxed) {
            win_native::trim_tree_working_sets();
        }
    });
}

#[tauri::command]
fn set_voice_priority(active: bool, in_voice: State<'_, InVoice>) {
    in_voice.0.store(active, Ordering::Relaxed);
    win_native::set_voice_tree_priority(active);
    if active {
        let flag = in_voice.0.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(1400));
            if flag.load(Ordering::Relaxed) {
                win_native::set_voice_tree_priority(true);
            }
        });
    }
}

#[tauri::command]
fn save_secure_session(payload: String) -> Result<(), String> {
    let path = session_file_path()?;
    let encrypted = win_native::dpapi_encrypt(payload.as_bytes())?;
    std::fs::write(path, encrypted).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_secure_session() -> Result<Option<String>, String> {
    let path = session_file_path()?;
    if !path.exists() {
        return Ok(None);
    }
    let cipher = std::fs::read(&path).map_err(|e| e.to_string())?;
    if cipher.is_empty() {
        return Ok(None);
    }
    let plain = win_native::dpapi_decrypt(&cipher)?;
    String::from_utf8(plain).map(Some).map_err(|e| e.to_string())
}

#[tauri::command]
fn clear_secure_session() -> Result<(), String> {
    let path = session_file_path()?;
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

#[tauri::command]
fn save_pc_backup(payload: String) -> Result<(), String> {
    let path = pc_backup_file_path()?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, payload.as_bytes()).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).or_else(|_| std::fs::write(&path, payload.as_bytes())).map_err(|e| e.to_string())
}

#[tauri::command]
fn load_pc_backup() -> Result<Option<String>, String> {
    let path = pc_backup_file_path()?;
    if !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    if raw.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(raw))
}

#[tauri::command]
fn clear_pc_backup() -> Result<(), String> {
    let path = pc_backup_file_path()?;
    if path.exists() {
        let _ = std::fs::remove_file(path);
    }
    Ok(())
}

#[tauri::command]
fn take_pending_invite(pending: State<'_, PendingInvite>) -> Option<String> {
    pending.0.lock().unwrap().take()
}

#[tauri::command]
fn win_minimize(window: tauri::WebviewWindow, in_voice: State<'_, InVoice>) {
    let _ = window.minimize();
    if !in_voice.0.load(Ordering::Relaxed) {
        win_native::trim_working_set();
    }
}

#[tauri::command]
fn win_toggle_maximize(window: tauri::WebviewWindow) {
    if window.is_maximized().unwrap_or(false) { let _ = window.unmaximize(); } else { let _ = window.maximize(); }
}

#[tauri::command]
fn win_hide_to_tray(app: AppHandle, window: tauri::WebviewWindow, pref: State<'_, CloseToTray>, in_voice: State<'_, InVoice>) {
    if pref.0.load(Ordering::Relaxed) {
        let _ = app.emit("window-visibility", false);
        let _ = window.hide();
        schedule_tray_trim(in_voice.0.clone());
    } else {
        app.exit(0);
    }
}

#[tauri::command]
fn bring_window_to_front(app: AppHandle) {
    bring_to_front(&app);
}

#[tauri::command]
fn detect_running_game() -> Option<String> {
    #[cfg(windows)]
    {
        win_native::detect_running_game()
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[tauri::command]
fn flash_taskbar(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let focused = w.is_focused().unwrap_or(false);
        if !focused {
            let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
        }
    }
}

#[tauri::command]
fn show_native_notification(title: String, body: String) {
    #[cfg(windows)]
    {
        let safe_title: String = title.chars().filter(|c| !c.is_control()).take(120).collect();
        let safe_body: String = body.chars().filter(|c| !c.is_control()).take(240).collect();
        std::thread::spawn(move || {
            use std::os::windows::process::CommandExt;
            let script = r#"
$t = [System.Security.SecurityElement]::Escape($env:CAKMADC_NT_TITLE)
$b = [System.Security.SecurityElement]::Escape($env:CAKMADC_NT_BODY)
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastGeneric'><text>$t</text><text>$b</text></binding></visual></toast>")
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('com.sesegel.desktop').Show($toast)
"#;
            let mut cmd = std::process::Command::new("powershell.exe");
            cmd.args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script])
                .env("CAKMADC_NT_TITLE", safe_title)
                .env("CAKMADC_NT_BODY", safe_body)
                .creation_flags(0x0800_0000);
            let _ = cmd.status();
        });
    }
}

#[tauri::command]
fn set_close_to_tray(enabled: bool, pref: State<'_, CloseToTray>) {
    pref.0.store(enabled, Ordering::Relaxed);
}

#[tauri::command]
fn get_resource_usage(tracker: State<'_, CpuTracker>) -> ResourceSnapshot {
    let mut guard = tracker.0.lock().unwrap();
    win_native::collect_snapshot(&mut guard)
}

#[tauri::command]
fn set_global_shortcuts(
    app: AppHandle,
    bindings: Vec<(String, String)>,
    watcher: State<'_, InputWatcher>,
) -> Result<Vec<String>, String> {
    let _ = app.global_shortcut().unregister_all();
    let mut failed = Vec::new();
    let mut mouse_binds = Vec::new();
    for (action, accel) in bindings {
        let trimmed = accel.trim();
        if trimmed.is_empty() { continue; }
        if let Some((vk, ctrl, alt, shift)) = parse_mouse_accel(trimmed) {
            mouse_binds.push(MouseBind {
                action,
                vk,
                ctrl,
                alt,
                shift,
                was_down: win_native::is_vk_down(vk),
            });
            continue;
        }
        let act = action.clone();
        let res = app.global_shortcut().on_shortcut(trimmed, move |ah, _, ev| {
            if ev.state() == ShortcutState::Pressed { let _ = ah.emit("global-action", &act); }
        });
        if res.is_err() { failed.push(action); }
    }
    {
        let (lock, cvar) = &*watcher.0;
        let mut st = lock.lock().unwrap();
        st.mouse_binds = mouse_binds;
        cvar.notify_all();
    }
    Ok(failed)
}

#[tauri::command]
fn set_global_ptt(code: Option<String>, watcher: State<'_, InputWatcher>) {
    let next = code.as_deref().and_then(code_to_vk).map(|vk| PttBind {
        vk,
        was_down: win_native::is_vk_down(vk),
    });
    let (lock, cvar) = &*watcher.0;
    let mut st = lock.lock().unwrap();
    st.ptt = next;
    cvar.notify_all();
}

fn parse_semver_tuple(v: &str) -> (u64, u64, u64) {
    let clean = v.trim().trim_start_matches(['v', 'V']);
    let mut parts = clean.split('.').map(|s| s.parse::<u64>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

#[tauri::command]
fn get_app_version(app: AppHandle) -> String {
    let tauri_ver = app.package_info().version.to_string();
    let cargo_ver = env!("CARGO_PKG_VERSION").to_string();
    if parse_semver_tuple(&tauri_ver) >= parse_semver_tuple(&cargo_ver) {
        tauri_ver
    } else {
        cargo_ver
    }
}

#[tauri::command]
fn start_system_audio_capture(
    app: AppHandle,
    sys_audio: State<'_, SystemAudioState>,
    target_pid: Option<u32>,
) -> Result<(), String> {
    let mut guard = sys_audio.0.lock().unwrap();
    if let Some(prev) = guard.take() {
        prev.store(false, Ordering::Relaxed);
    }
    let running = Arc::new(AtomicBool::new(true));
    let running_thread = running.clone();
    *guard = Some(running);
    std::thread::spawn(move || {
        let _ = win_native::run_wasapi_loopback(app, running_thread, target_pid);
    });
    Ok(())
}

#[tauri::command]
fn list_audio_apps() -> Vec<AudioAppInfo> {
    win_native::list_audio_apps()
}

#[tauri::command]
fn stop_system_audio_capture(sys_audio: State<'_, SystemAudioState>) {
    let mut guard = sys_audio.0.lock().unwrap();
    if let Some(prev) = guard.take() {
        prev.store(false, Ordering::Relaxed);
    }
}

#[tauri::command]
async fn check_latest_release() -> Result<String, String> {
    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let mut cmd = std::process::Command::new("curl.exe");
        cmd.args([
            "-fsSL",
            "-H", "User-Agent: CakmaDC-Updater",
            "-H", "Accept: application/vnd.github+json",
            "--connect-timeout", "10",
            "--max-time", "20",
            "https://api.github.com/repos/aso6060/cakmadc/releases/latest",
        ]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        if let Ok(out) = cmd.output() {
            if out.status.success() && !out.stdout.is_empty() {
                if let Ok(s) = String::from_utf8(out.stdout) {
                    if s.trim_start().starts_with('{') {
                        return Ok(s);
                    }
                }
            }
        }

        // Fallback when GitHub API is rate-limited: resolve latest tag via web redirect!
        let mut fb = std::process::Command::new("curl.exe");
        fb.args([
            "-fsSL",
            "-I",
            "-o", "NUL",
            "-w", "%{url_effective}",
            "-H", "User-Agent: CakmaDC-Updater",
            "--connect-timeout", "10",
            "--max-time", "20",
            "https://github.com/aso6060/cakmadc/releases/latest",
        ]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            fb.creation_flags(0x0800_0000);
        }
        let fb_out = fb.output().map_err(|e| format!("Güncelleme kontrolü başlatılamadı: {e}"))?;
        let eff_url = String::from_utf8_lossy(&fb_out.stdout).trim().to_string();
        if let Some(pos) = eff_url.rfind("/releases/tag/") {
            let tag = eff_url[pos + "/releases/tag/".len()..].trim().trim_matches('/').to_string();
            if !tag.is_empty() && tag.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_') {
                let synth = format!(
                    r#"{{"tag_name":"{tag}","body":"Yeni sürüm hazır.","assets":[{{"name":"CakmaDC.exe","browser_download_url":"https://github.com/aso6060/cakmadc/releases/download/{tag}/CakmaDC.exe"}}]}}"#
                );
                return Ok(synth);
            }
        }
        Err("GitHub sürüm bilgisi alınamadı".into())
    })
    .await
    .map_err(|e| format!("Güncelleme görevi hatası: {e}"))?
}

#[tauri::command]
async fn download_file(url: String, filename: String) -> Result<String, String> {
    let clean_url = url.trim().to_string();
    let allowed = !clean_url.contains("..")
        && (clean_url.starts_with("https://cakmadc-production.up.railway.app/api/files/")
            || clean_url.starts_with("https://cakmadc-kabw.onrender.com/api/files/")
            || (clean_url.starts_with("https://")
                && clean_url.contains("/api/files/")
                && (clean_url.contains(".up.railway.app/api/files/")
                    || clean_url.contains(".koyeb.app/api/files/")
                    || clean_url.contains(".onrender.com/api/files/")))
            || clean_url.starts_with("http://127.0.0.1:")
            || clean_url.starts_with("http://localhost:"));
    if !allowed || clean_url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Geçersiz dosya indirme adresi".into());
    }

    let safe_name: String = filename
        .trim()
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' | '\r' | '\n' => '_',
            _ => c,
        })
        .take(120)
        .collect();
    let final_name = if safe_name.trim_matches('.').is_empty() {
        "dosya.bin".to_string()
    } else {
        safe_name
    };

    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let base = std::env::var("USERPROFILE")
            .map(PathBuf::from)
            .unwrap_or_else(|_| std::env::temp_dir());
        let dl_dir = base.join("Downloads");
        let _ = std::fs::create_dir_all(&dl_dir);

        let mut dest = dl_dir.join(&final_name);
        if dest.exists() {
            let p = PathBuf::from(&final_name);
            let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("dosya");
            let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");
            for n in 1..=999 {
                let candidate = if ext.is_empty() {
                    format!("{stem} ({n})")
                } else {
                    format!("{stem} ({n}).{ext}")
                };
                let cand_path = dl_dir.join(&candidate);
                if !cand_path.exists() {
                    dest = cand_path;
                    break;
                }
            }
        }

        let mut cmd = std::process::Command::new("curl.exe");
        cmd.args([
            "-fSL",
            "--retry", "2",
            "--connect-timeout", "15",
            "--max-time", "300",
            "-o",
        ])
        .arg(&dest)
        .arg(&clean_url);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let status = cmd.status().map_err(|e| format!("İndirme başlatılamadı: {e}"))?;
        if !status.success() {
            let _ = std::fs::remove_file(&dest);
            return Err("Dosya indirilemedi".into());
        }
        Ok(dest.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("İndirme hatası: {e}"))?
}

#[tauri::command]
fn reveal_in_folder(path: String) -> Result<(), String> {
    let p = PathBuf::from(path.trim());
    if !p.exists() {
        return Err("Dosya bulunamadı".into());
    }
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("explorer.exe")
            .arg(format!("/select,{}", p.display()))
            .spawn();
    }
    Ok(())
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let trimmed = url.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("https://") || lower.starts_with("http://"))
        || trimmed.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err("Geçersiz bağlantı".into());
    }
    win_native::open_url_in_browser(trimmed)
}

#[cfg(windows)]
fn spawn_windows_relaunch(
    old_pid: u32,
    exe_path: &std::path::Path,
    old_path: Option<&std::path::Path>,
    setup_path: Option<&std::path::Path>,
) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

    let script_path = std::env::temp_dir().join(format!("cakmadc-relaunch-{old_pid}.ps1"));
    let script_body = r#"$ErrorActionPreference = 'SilentlyContinue'
$pidOld = [int]$env:CAKMADC_OLD_PID
$exe = $env:CAKMADC_NEW_EXE
$oldFile = $env:CAKMADC_OLD_EXE
$setupExe = $env:CAKMADC_SETUP_EXE

for ($i = 0; $i -lt 100; $i++) {
  if (-not (Get-Process -Id $pidOld -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 200
}

if ($setupExe -and (Test-Path -LiteralPath $setupExe)) {
  $sp = Start-Process -FilePath $setupExe -ArgumentList '/S' -PassThru
  if ($sp) { $null = $sp.WaitForExit(120000) }
  Remove-Item -LiteralPath $setupExe -Force -ErrorAction SilentlyContinue
}

Start-Sleep -Milliseconds 600

if ($oldFile -and (Test-Path -LiteralPath $oldFile)) {
  for ($j = 0; $j -lt 12; $j++) {
    try {
      Remove-Item -LiteralPath $oldFile -Force -ErrorAction Stop
      break
    } catch {
      Start-Sleep -Milliseconds 250
    }
  }
}

if ($exe -and (Test-Path -LiteralPath $exe)) {
  $workDir = Split-Path -Parent $exe
  Start-Process -FilePath $exe -ArgumentList '--after-update' -WorkingDirectory $workDir
}

Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force -ErrorAction SilentlyContinue
"#;
    let mut bytes = Vec::with_capacity(3 + script_body.len());
    bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    bytes.extend_from_slice(script_body.as_bytes());
    std::fs::write(&script_path, &bytes).map_err(|e| format!("Yeniden başlatma betiği yazılamadı: {e}"))?;

    let mut helper = std::process::Command::new("powershell.exe");
    helper
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-WindowStyle",
            "Hidden",
            "-File",
        ])
        .arg(&script_path)
        .env("CAKMADC_OLD_PID", old_pid.to_string())
        .env("CAKMADC_NEW_EXE", exe_path)
        .env("CAKMADC_OLD_EXE", old_path.map(|p| p.as_os_str()).unwrap_or_default())
        .env("CAKMADC_SETUP_EXE", setup_path.map(|p| p.as_os_str()).unwrap_or_default())
        .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);

    helper
        .spawn()
        .map_err(|e| format!("Güncelleme kuruldu ancak yeniden başlatılamadı: {e}"))?;
    Ok(())
}

fn finish_update_exit(app: &AppHandle) {
    app.exit(0);
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(900));
        std::process::exit(0);
    });
}

#[tauri::command]
async fn install_update(app: AppHandle, download_url: String) -> Result<(), String> {
    let url = download_url.trim().to_string();
    if !url.starts_with(ALLOWED_UPDATE_PREFIX)
        || !url.to_ascii_lowercase().ends_with(".exe")
        || url.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("Geçersiz güncelleme bağlantısı".into());
    }

    let exe_path = std::env::current_exe().map_err(|e| format!("Uygulama yolu alınamadı: {e}"))?;
    let is_setup_installer = url.to_ascii_lowercase().contains("setup");
    if is_setup_installer {
        let setup_path = std::env::temp_dir().join("CakmaDC-Setup-Update.exe");
        let setup_dl = setup_path.clone();
        let url_dl = url.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            let _ = std::fs::remove_file(&setup_dl);
            let mut cmd = std::process::Command::new("curl.exe");
            cmd.args(["-fSL", "--retry", "2", "--connect-timeout", "15", "--max-time", "180", "-o"])
                .arg(&setup_dl)
                .arg(&url_dl);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let status = cmd.status().map_err(|e| format!("İndirme başlatılamadı: {e}"))?;
            if !status.success() {
                let _ = std::fs::remove_file(&setup_dl);
                return Err("Kurulum dosyası indirilemedi".into());
            }
            let meta = std::fs::metadata(&setup_dl).map_err(|e| format!("Dosya okunamadı: {e}"))?;
            if meta.len() < 500_000 {
                let _ = std::fs::remove_file(&setup_dl);
                return Err("İndirilen kurulum dosyası eksik veya bozuk".into());
            }
            let mut head = [0u8; 2];
            let mut f = std::fs::File::open(&setup_dl).map_err(|e| e.to_string())?;
            std::io::Read::read_exact(&mut f, &mut head).map_err(|e| e.to_string())?;
            if &head != b"MZ" {
                let _ = std::fs::remove_file(&setup_dl);
                return Err("İndirilen dosya geçerli bir Windows kurulumu değil".into());
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("İndirme görevi hatası: {e}"))??;

        #[cfg(windows)]
        spawn_windows_relaunch(std::process::id(), &exe_path, None, Some(&setup_path))?;
        #[cfg(not(windows))]
        {
            std::process::Command::new(&setup_path)
                .arg("/S")
                .spawn()
                .map_err(|e| format!("Güncelleme kurulumu başlatılamadı: {e}"))?;
        }
        finish_update_exit(&app);
        return Ok(());
    }

    let mut new_os = exe_path.as_os_str().to_os_string();
    new_os.push(".new");
    let new_path = PathBuf::from(new_os);

    let mut old_os = exe_path.as_os_str().to_os_string();
    old_os.push(".old");
    let old_path = PathBuf::from(old_os);

    let new_path_dl = new_path.clone();
    let url_dl = url.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let _ = std::fs::remove_file(&new_path_dl);
        let mut cmd = std::process::Command::new("curl.exe");
        cmd.args([
            "-fSL",
            "--retry", "2",
            "--connect-timeout", "15",
            "--max-time", "180",
            "-o",
        ])
        .arg(&new_path_dl)
        .arg(&url_dl);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let status = cmd.status().map_err(|e| format!("İndirme başlatılamadı: {e}"))?;
        if !status.success() {
            let _ = std::fs::remove_file(&new_path_dl);
            return Err("Güncelleme dosyası indirilemedi".into());
        }
        let meta = std::fs::metadata(&new_path_dl).map_err(|e| format!("Dosya okunamadı: {e}"))?;
        if meta.len() < 500_000 {
            let _ = std::fs::remove_file(&new_path_dl);
            return Err("İndirilen dosya eksik veya bozuk".into());
        }
        let mut head = [0u8; 2];
        let mut f = std::fs::File::open(&new_path_dl).map_err(|e| e.to_string())?;
        std::io::Read::read_exact(&mut f, &mut head).map_err(|e| e.to_string())?;
        if &head != b"MZ" {
            let _ = std::fs::remove_file(&new_path_dl);
            return Err("İndirilen dosya geçerli bir Windows uygulaması değil".into());
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("İndirme görevi hatası: {e}"))??;

    let _ = std::fs::remove_file(&old_path);
    std::fs::rename(&exe_path, &old_path).map_err(|e| format!("Mevcut dosya taşınamadı: {e}"))?;
    if let Err(e) = std::fs::rename(&new_path, &exe_path) {
        let _ = std::fs::rename(&old_path, &exe_path);
        return Err(format!("Yeni sürüm yerleştirilemedi: {e}"));
    }

    #[cfg(windows)]
    spawn_windows_relaunch(std::process::id(), &exe_path, Some(&old_path), None)?;
    #[cfg(not(windows))]
    {
        let mut restart = std::process::Command::new(&exe_path);
        restart.arg("--after-update");
        if let Err(e) = restart.spawn() {
            return Err(format!("Güncelleme kuruldu ancak yeniden başlatılamadı: {e}"));
        }
    }

    finish_update_exit(&app);
    Ok(())
}

pub fn run() {
    cleanup_old_update_files();
    let startup_invite = find_invite_in_args();
    let after_update = std::env::args().any(|a| a == "--after-update");

    let mut bound = StdTcpListener::bind(SINGLE_INSTANCE_ADDR);
    if bound.is_err() && after_update {
        for _ in 0..50 {
            std::thread::sleep(std::time::Duration::from_millis(200));
            bound = StdTcpListener::bind(SINGLE_INSTANCE_ADDR);
            if bound.is_ok() {
                break;
            }
        }
    }

    let instance_listener = match bound {
        Ok(l) => {
            let _ = l.set_nonblocking(true);
            Some(l)
        }
        Err(_) => {
            if let Ok(mut stream) = StdTcpStream::connect(SINGLE_INSTANCE_ADDR) {
                if let Some(code) = startup_invite {
                    let _ = stream.write_all(format!("INVITE:{code}\n").as_bytes());
                } else {
                    let _ = stream.write_all(b"SHOW\n");
                }
            }
            return;
        }
    };

    win_native::register_custom_protocols();

    let close_to_tray = Arc::new(AtomicBool::new(true));
    let close_pref_win = close_to_tray.clone();
    let in_voice = Arc::new(AtomicBool::new(false));
    let in_voice_win = in_voice.clone();
    let input_watcher = Arc::new((
        Mutex::new(InputWatchState { mouse_binds: Vec::new(), ptt: None }),
        Condvar::new(),
    ));
    let watcher_for_thread = input_watcher.clone();

    tauri::Builder::default()
        .manage(CloseToTray(close_to_tray))
        .manage(InVoice(in_voice))
        .manage(CpuTracker(Mutex::new(HashMap::new())))
        .manage(PendingInvite(Mutex::new(startup_invite)))
        .manage(InputWatcher(input_watcher))
        .manage(SystemAudioState(Mutex::new(None)))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .setup(move |app| {
            // Lightweight Windows global mouse-button & Push-to-Talk watcher (parks at 0% CPU when unused)
            {
                let ah_input = app.handle().clone();
                let watch_pair = watcher_for_thread.clone();
                std::thread::spawn(move || {
                    let (lock, cvar) = &*watch_pair;
                    loop {
                        let mut actions_to_emit: Vec<String> = Vec::new();
                        let mut ptt_event: Option<bool> = None;
                        {
                            let mut st = lock.lock().unwrap();
                            while st.mouse_binds.is_empty() && st.ptt.is_none() {
                                st = cvar.wait(st).unwrap();
                            }
                            let ctrl_down = win_native::is_vk_down(0x11);
                            let alt_down = win_native::is_vk_down(0x12);
                            let shift_down = win_native::is_vk_down(0x10);
                            for b in &mut st.mouse_binds {
                                let key_down = win_native::is_vk_down(b.vk);
                                let mods_ok = (b.ctrl == ctrl_down) && (b.alt == alt_down) && (b.shift == shift_down);
                                let active = key_down && mods_ok;
                                if active && !b.was_down {
                                    actions_to_emit.push(b.action.clone());
                                }
                                b.was_down = active;
                            }
                            if let Some(ref mut ptt) = st.ptt {
                                let down = win_native::is_vk_down(ptt.vk);
                                if down != ptt.was_down {
                                    ptt.was_down = down;
                                    ptt_event = Some(down);
                                }
                            }
                        }
                        for act in actions_to_emit {
                            let _ = ah_input.emit("global-action", act);
                        }
                        if let Some(pressed) = ptt_event {
                            let _ = ah_input.emit("global-ptt", pressed);
                        }
                        std::thread::sleep(std::time::Duration::from_millis(16));
                    }
                });
            }
            if let Some(std_l) = instance_listener {
                let ah_inst = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(listener) = tokio::net::TcpListener::from_std(std_l) {
                        while let Ok((sock, _)) = listener.accept().await {
                            let mut line = String::new();
                            let mut reader = BufReader::new(sock);
                            let _ = reader.read_line(&mut line).await;
                            let trimmed = line.trim();
                            bring_to_front(&ah_inst);
                            if let Some(code) = trimmed.strip_prefix("INVITE:") {
                                if !code.is_empty() {
                                    let _ = ah_inst.emit("deep-link-invite", code.to_string());
                                }
                            }
                        }
                    }
                });
            }

            let show = MenuItem::with_id(app, "show", "ÇakmaDC'yi Göster", true, None::<&str>)?;
            let mute = MenuItem::with_id(app, "mute", "Mikrofon Aç/Kapat", true, None::<&str>)?;
            let deaf = MenuItem::with_id(app, "deafen", "Sağırlaştır", true, None::<&str>)?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Çıkış", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show, &sep1, &mute, &deaf, &sep2, &quit])?;

            let mut tb = TrayIconBuilder::new()
                .menu(&menu)
                .show_menu_on_left_click(false)
                .tooltip("ÇakmaDC")
                .on_menu_event(|ah, ev| match ev.id.as_ref() {
                    "show" => bring_to_front(ah),
                    "mute" => { let _ = ah.emit("global-action", "mute"); }
                    "deafen" => { let _ = ah.emit("global-action", "deafen"); }
                    "quit" => ah.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| match ev {
                    TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }
                    | TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => {
                        bring_to_front(tray.app_handle());
                    }
                    _ => {}
                });
            if let Some(icon) = app.default_window_icon() { tb = tb.icon(icon.clone()); }
            let _ = tb.build(app)?;

            let hm = app.handle().clone();
            let _ = app.global_shortcut().on_shortcut(Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyM), move |_, _, ev| {
                if ev.state() == ShortcutState::Pressed { let _ = hm.emit("global-action", "mute"); }
            });
            let hd = app.handle().clone();
            let _ = app.global_shortcut().on_shortcut(Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyD), move |_, _, ev| {
                if ev.state() == ShortcutState::Pressed { let _ = hd.emit("global-action", "deafen"); }
            });

            if let Some(win) = app.get_webview_window("main") {
                let wc = win.clone();
                let ah_close = app.handle().clone();
                win.on_window_event(move |ev| {
                    match ev {
                        WindowEvent::CloseRequested { api, .. } => {
                            if close_pref_win.load(Ordering::Relaxed) {
                                api.prevent_close();
                                let _ = ah_close.emit("window-visibility", false);
                                let _ = wc.hide();
                                schedule_tray_trim(in_voice_win.clone());
                            } else {
                                ah_close.exit(0);
                            }
                        }
                        WindowEvent::Focused(focused) => {
                            let _ = ah_close.emit("window-focus", *focused);
                            if *focused {
                                let _ = wc.request_user_attention(None);
                            } else if in_voice_win.load(Ordering::Relaxed) {
                                let iv = in_voice_win.clone();
                                std::thread::spawn(move || {
                                    std::thread::sleep(std::time::Duration::from_millis(160));
                                    if iv.load(Ordering::Relaxed) {
                                        win_native::set_voice_tree_priority(true);
                                    }
                                });
                            }
                        }
                        _ => {}
                    }
                });
            }
            if after_update {
                bring_to_front(app.handle());
            }
            win_native::trim_working_set();
            win_native::set_voice_tree_priority(false);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            save_secure_session,
            load_secure_session,
            clear_secure_session,
            save_pc_backup,
            load_pc_backup,
            clear_pc_backup,
            take_pending_invite,
            win_minimize,
            win_toggle_maximize,
            win_hide_to_tray,
            bring_window_to_front,
            flash_taskbar,
            detect_running_game,
            show_native_notification,
            set_close_to_tray,
            set_voice_priority,
            get_resource_usage,
            set_global_shortcuts,
            set_global_ptt,
            get_app_version,
            check_latest_release,
            download_file,
            reveal_in_folder,
            open_external_url,
            start_system_audio_capture,
            stop_system_audio_capture,
            list_audio_apps,
            install_update
        ])
        .run(tauri::generate_context!())
        .expect("ÇakmaDC başlatılamadı");
}

#[cfg(all(test, windows))]
mod tests {
    use super::win_native;
    use windows::Win32::Media::Audio::IAudioCaptureClient;
    use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_MULTITHREADED};

    #[test]
    fn process_excluded_loopback_activates_and_starts() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let (target_pid, exact) = win_native::find_own_audio_service_pid();
            let res = win_native::activate_process_loopback(target_pid, false);
            match res {
                Ok((client, channels, rate, bits, is_float)) => {
                    println!(
                        "PROCESS_LOOPBACK_EXCLUDE OK: pid={target_pid} exact={exact} channels={channels} rate={rate} bits={bits} is_float={is_float}"
                    );
                    let cap: IAudioCaptureClient = client.GetService().expect("GetService IAudioCaptureClient");
                    client.Start().expect("IAudioClient::Start");
                    std::thread::sleep(std::time::Duration::from_millis(40));
                    let _ = cap.GetNextPacketSize().expect("GetNextPacketSize");
                    client.Stop().expect("IAudioClient::Stop");
                }
                Err(e) => {
                    CoUninitialize();
                    panic!("activate_process_loopback(exclude) failed: {e}");
                }
            }
            CoUninitialize();
        }
    }

    #[test]
    fn process_included_loopback_activates_and_starts() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            let apps = win_native::list_audio_apps();
            println!("AUDIO_APPS ({}): {:?}", apps.len(), apps.iter().map(|a| format!("{} [{} active={}]", a.label, a.pid, a.active)).collect::<Vec<_>>());
            let target_pid = apps.first().map(|a| a.pid).unwrap_or_else(std::process::id);
            let res = win_native::activate_process_loopback(target_pid, true);
            match res {
                Ok((client, channels, rate, bits, is_float)) => {
                    println!(
                        "PROCESS_LOOPBACK_INCLUDE OK: pid={target_pid} channels={channels} rate={rate} bits={bits} is_float={is_float}"
                    );
                    let cap: IAudioCaptureClient = client.GetService().expect("GetService IAudioCaptureClient");
                    client.Start().expect("IAudioClient::Start");
                    std::thread::sleep(std::time::Duration::from_millis(40));
                    let _ = cap.GetNextPacketSize().expect("GetNextPacketSize");
                    client.Stop().expect("IAudioClient::Stop");
                }
                Err(e) => {
                    CoUninitialize();
                    panic!("activate_process_loopback(include) failed: {e}");
                }
            }
            CoUninitialize();
        }
    }
}
