use std::ffi::OsString;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows_sys::Win32::System::Registry::{
    HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ, RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW,
};

const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\0";
const VALUE: &str = "Aperture\0";

fn quoted_exe(path: &Path) -> OsString {
    let mut command = OsString::from("\"");
    command.push(path);
    command.push("\"");
    command
}

fn command() -> io::Result<Vec<u16>> {
    Ok(quoted_exe(&std::env::current_exe()?)
        .encode_wide()
        .chain([0])
        .collect())
}

pub fn enabled() -> bool {
    let Ok(expected) = command() else {
        return false;
    };
    let key: Vec<u16> = RUN_KEY.encode_utf16().collect();
    let name: Vec<u16> = VALUE.encode_utf16().collect();
    let mut value = vec![0u16; expected.len()];
    let mut bytes = size_of_val(value.as_slice()) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_SZ,
            null_mut(),
            value.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    status == ERROR_SUCCESS && value == expected
}

pub fn set(enabled: bool) -> io::Result<()> {
    let key: Vec<u16> = RUN_KEY.encode_utf16().collect();
    let name: Vec<u16> = VALUE.encode_utf16().collect();
    let status = if enabled {
        let value = command()?;
        unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                key.as_ptr(),
                name.as_ptr(),
                REG_SZ,
                value.as_ptr().cast(),
                size_of_val(value.as_slice()) as u32,
            )
        }
    } else {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr()) }
    };
    match status {
        ERROR_SUCCESS => Ok(()),
        ERROR_FILE_NOT_FOUND if !enabled => Ok(()),
        error => Err(io::Error::from_raw_os_error(error as i32)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_executable_paths_with_spaces_and_unicode() {
        assert_eq!(
            quoted_exe(Path::new(r"C:\Outils photo\Écran\aperture.exe")),
            r#""C:\Outils photo\Écran\aperture.exe""#
        );
    }
}
