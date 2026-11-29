use std::fmt;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, mpsc};
use std::thread::{self, JoinHandle};

use crate::io::local_time;

const MAX_BYTES: u64 = 1024 * 1024;
static SENDER: OnceLock<mpsc::Sender<Option<String>>> = OnceLock::new();

macro_rules! log {
    ($($args:tt)*) => {
        $crate::log::write(format_args!($($args)*))
    };
}
pub(crate) use log;

pub(crate) struct Worker(Option<JoinHandle<()>>);

pub(crate) fn start() -> Worker {
    let (sender, receiver) = mpsc::channel();
    let _ = SENDER.set(sender);
    Worker(
        thread::Builder::new()
            .name("aperture-log".into())
            .spawn(move || {
                let dir = log_dir();
                if let Some(dir) = &dir {
                    rotate(dir);
                }
                while let Ok(Some(line)) = receiver.recv() {
                    write_line(dir.as_deref(), &line);
                }
            })
            .ok(),
    )
}

impl Drop for Worker {
    fn drop(&mut self) {
        if let Some(thread) = self.0.take() {
            if let Some(sender) = SENDER.get() {
                let _ = sender.send(None);
            }
            let _ = thread.join();
        }
    }
}

pub(crate) fn write(args: fmt::Arguments<'_>) {
    let time = local_time();
    let message = args.to_string().replace(['\r', '\n'], " ");
    let line = format!(
        "{:04}-{:02}-{:02} {:02}:{:02}:{:02}.{:03} {message}\n",
        time.wYear,
        time.wMonth,
        time.wDay,
        time.wHour,
        time.wMinute,
        time.wSecond,
        time.wMilliseconds
    );
    if let Some(sender) = SENDER.get() {
        let _ = sender.send(Some(line));
    } else {
        write_line(log_dir().as_deref(), &line);
    }
}

pub(crate) fn log_dir() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Aperture"))
}

fn write_line(dir: Option<&Path>, line: &str) {
    let _ = io::stderr().write_all(line.as_bytes());
    if let Some(dir) = dir
        && fs::create_dir_all(dir).is_ok()
        && let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(dir.join("aperture.log"))
    {
        let _ = file.write_all(line.as_bytes());
    }
}

fn rotate(dir: &Path) {
    let path = dir.join("aperture.log");
    if fs::metadata(&path).is_ok_and(|metadata| metadata.len() > MAX_BYTES) {
        let _ = fs::rename(path, dir.join("aperture.old.log"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotation_replaces_the_previous_log_only_above_one_mebibyte() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("aperture.log");
        let old = dir.path().join("aperture.old.log");
        let one_mebibyte = vec![b'a'; 1024 * 1024];
        fs::write(&old, b"older log").unwrap();
        fs::write(&path, &one_mebibyte).unwrap();
        rotate(dir.path());
        assert_eq!(fs::read(&path).unwrap(), one_mebibyte);
        assert_eq!(fs::read(&old).unwrap(), b"older log");

        let oversized = vec![b'b'; 1024 * 1024 + 1];
        fs::write(&path, &oversized).unwrap();
        rotate(dir.path());
        assert!(!path.exists());
        assert_eq!(fs::read(&old).unwrap(), oversized);
    }
}
