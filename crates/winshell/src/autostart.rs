use std::{
    env,
    ffi::{OsStr, OsString},
    io,
};

use windows_registry::{CURRENT_USER, HSTRING};

struct Keys<'a> {
    run: &'a str,
    approved: &'a str,
}

const KEYS: Keys<'_> = Keys {
    run: r"Software\Microsoft\Windows\CurrentVersion\Run",
    approved: r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
};

pub struct Autostart {
    name: &'static str,
    args: &'static str,
}

impl Autostart {
    /// Uses the given app name for the Windows Run entry.
    pub const fn new(name: &'static str) -> Self {
        Self { name, args: "" }
    }

    /// Appends the arguments as written after the quoted executable path.
    pub const fn args(self, args: &'static str) -> Self {
        Self { args, ..self }
    }

    /// Checks whether Windows is set to run this exact command at sign-in.
    pub fn enabled(&self) -> bool {
        self.enabled_in(&KEYS)
    }

    /// Sets whether Windows should run this app at sign-in and clears any
    /// StartupApproved override for the entry.
    pub fn set(&self, enabled: bool) -> io::Result<()> {
        self.set_in(&KEYS, enabled)
    }

    fn enabled_in(&self, keys: &Keys<'_>) -> bool {
        let Ok(executable) = env::current_exe() else {
            return false;
        };
        let expected = command(executable.as_os_str(), self.args);
        let run = CURRENT_USER
            .open(keys.run)
            .and_then(|key| key.get_hstring(self.name))
            .ok();
        let approved = missing_ok(
            CURRENT_USER
                .open(keys.approved)
                .and_then(|key| key.get_value(self.name)),
        );
        approved.is_ok_and(|value| is_enabled(run.as_deref(), &expected, value.as_deref()))
    }

    fn set_in(&self, keys: &Keys<'_>, enabled: bool) -> io::Result<()> {
        if enabled {
            let executable = env::current_exe()?;
            let command = command(executable.as_os_str(), self.args);
            CURRENT_USER
                .create(keys.run)
                .and_then(|key| key.set_hstring(self.name, &command))
                .map_err(registry_error)?;
        } else {
            self.remove_from(keys.run)?;
        }
        self.remove_from(keys.approved)
    }

    fn remove_from(&self, path: &str) -> io::Result<()> {
        missing_ok(
            CURRENT_USER
                .options()
                .write()
                .open(path)
                .and_then(|key| key.remove_value(self.name)),
        )?;
        Ok(())
    }
}

fn command(executable: &OsStr, args: &str) -> HSTRING {
    let mut command = OsString::from("\"");
    command.push(executable);
    command.push("\"");
    if !args.is_empty() {
        command.push(" ");
        command.push(args);
    }
    HSTRING::from(command)
}

fn is_enabled(run: Option<&[u16]>, expected: &[u16], approved: Option<&[u8]>) -> bool {
    run == Some(expected)
        && approved.is_none_or(|flags| flags.first().is_some_and(|byte| byte & 1 == 0))
}

fn registry_error(error: impl Into<io::Error>) -> io::Error {
    let error = error.into();
    // windows-registry wraps Win32 errors in HRESULTs. Unwrap them so io::Error
    // exposes the native error kind, including NotFound.
    if let Some(code) = error.raw_os_error()
        && (code as u32) >> 16 == 0x8007
    {
        return io::Error::from_raw_os_error(code & 0xffff);
    }
    error
}

fn missing_ok<T>(result: windows_registry::Result<T>) -> io::Result<Option<T>> {
    match result.map_err(registry_error) {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use std::{
        os::windows::ffi::OsStringExt,
        process, thread,
        time::{SystemTime, UNIX_EPOCH},
    };

    use windows_registry::Type;

    use super::*;

    #[test]
    fn enabled_requires_exact_command_and_startup_approval() {
        let expected: Vec<u16> =
            r#""C:\Program Files\Example.exe" --autostart"#.encode_utf16().collect();
        let stale: Vec<u16> =
            r#""C:\Old Location\Example.exe" --autostart"#.encode_utf16().collect();
        let cases = [
            (None, None, false),
            (Some(expected.as_slice()), None, true),
            (Some(stale.as_slice()), None, false),
            (Some(expected.as_slice()), Some(&[3, 0][..]), false),
            (Some(expected.as_slice()), Some(&[2, 1]), true),
            (Some(expected.as_slice()), Some(&[]), false),
        ];
        for (run, approved, enabled) in cases {
            assert_eq!(is_enabled(run, &expected, approved), enabled);
        }
    }

    #[test]
    fn command_quotes_a_path_with_spaces_and_non_ascii() {
        let executable = OsStr::new(r"C:\Program Files\Café\例.exe");
        assert_eq!(command(executable, ""), r#""C:\Program Files\Café\例.exe""#);
        assert_eq!(
            command(executable, "--autostart"),
            r#""C:\Program Files\Café\例.exe" --autostart"#,
        );
    }

    #[test]
    fn command_preserves_unpaired_utf16() {
        let path = [0x43, 0x3a, 0x5c, 0xd800];
        let executable = OsString::from_wide(&path);
        assert_eq!(
            &*command(&executable, ""),
            &[0x22, 0x43, 0x3a, 0x5c, 0xd800, 0x22],
        );
    }

    struct ScratchKey(String);

    impl Drop for ScratchKey {
        fn drop(&mut self) {
            if let Err(error) = missing_ok(CURRENT_USER.remove_tree(&self.0))
                && !thread::panicking()
            {
                panic!("failed to remove {}: {error}", self.0);
            }
        }
    }

    #[test]
    fn registry_round_trip_clears_approval_and_accepts_repeated_sets() {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
        let scratch = ScratchKey(format!(
            r"Software\winshell-test\{}-{}",
            process::id(),
            now.as_nanos(),
        ));
        let keys = Keys {
            run: &format!(r"{}\Run", scratch.0),
            approved: &format!(r"{}\StartupApproved\Run", scratch.0),
        };
        const NAME: &str = "Example";
        let autostart = Autostart::new(NAME).args("--autostart");

        assert!(!autostart.enabled_in(&keys));
        autostart.set_in(&keys, false).unwrap();
        autostart.set_in(&keys, true).unwrap();
        assert!(autostart.enabled_in(&keys));

        let approved = CURRENT_USER.create(keys.approved).unwrap();
        approved.set_bytes(NAME, Type::Bytes, &[3, 0]).unwrap();
        assert!(!autostart.enabled_in(&keys));
        autostart.set_in(&keys, true).unwrap();
        assert!(autostart.enabled_in(&keys));
        assert_eq!(
            registry_error(approved.get_value(NAME).unwrap_err()).kind(),
            io::ErrorKind::NotFound,
        );
        autostart.set_in(&keys, true).unwrap();
        assert!(autostart.enabled_in(&keys));

        approved.set_bytes(NAME, Type::Bytes, &[3, 0]).unwrap();
        for _ in 0..2 {
            autostart.set_in(&keys, false).unwrap();
            assert!(!autostart.enabled_in(&keys));
        }
        assert_eq!(
            registry_error(approved.get_value(NAME).unwrap_err()).kind(),
            io::ErrorKind::NotFound,
        );
        let run = CURRENT_USER.open(keys.run).unwrap();
        assert_eq!(
            registry_error(run.get_hstring(NAME).unwrap_err()).kind(),
            io::ErrorKind::NotFound,
        );
    }
}
