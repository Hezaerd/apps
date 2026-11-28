use std::error::Error;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::ptr::null_mut;

use windows_sys::Win32::Foundation::SYSTEMTIME;
use windows_sys::Win32::Storage::FileSystem::MoveFileExW;
use windows_sys::Win32::System::Com::CoTaskMemFree;
use windows_sys::Win32::System::SystemInformation::GetLocalTime;
use windows_sys::Win32::UI::Shell::{FOLDERID_Pictures, KF_FLAG_DONT_VERIFY, SHGetKnownFolderPath};

use crate::shot::{Frame, Point, Shot};

pub fn capture() -> Result<Vec<Frame>, Box<dyn Error>> {
    xcap::Monitor::all()?
        .into_iter()
        .map(|monitor| {
            let image = monitor.capture_image()?;
            let shot = Shot {
                display: monitor.id()?,
                origin_px: (monitor.x()?, monitor.y()?),
                size_px: image.dimensions(),
                scale: f64::from(monitor.scale_factor()?),
            };
            Ok((shot, image.into_raw()))
        })
        .collect()
}

pub fn screenshots_path() -> io::Result<PathBuf> {
    let mut path = null_mut();
    let status = unsafe {
        SHGetKnownFolderPath(
            &FOLDERID_Pictures,
            KF_FLAG_DONT_VERIFY as u32,
            null_mut(),
            &mut path,
        )
    };
    let pictures = if status < 0 || path.is_null() {
        Err(io::Error::other(format!(
            "Windows could not locate Pictures (HRESULT {status:#010x})"
        )))
    } else {
        let len = (0..).take_while(|&i| unsafe { *path.add(i) } != 0).count();
        let wide = unsafe { std::slice::from_raw_parts(path, len) };
        Ok(std::ffi::OsString::from_wide(wide))
    };
    unsafe { CoTaskMemFree(path.cast()) };
    Ok(PathBuf::from(pictures?).join("Aperture"))
}

pub fn screenshots_dir() -> io::Result<PathBuf> {
    let dir = screenshots_path()?;
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn open_screenshots_folder(tx: &mut rune::Tx) {
    let result = screenshots_dir().and_then(|dir| tx.open_path(dir).map_err(io::Error::other));
    if let Err(error) = result {
        crate::log::log!("Aperture could not open the screenshots folder: {error}");
    }
}

pub(crate) fn local_time() -> SYSTEMTIME {
    let mut time = SYSTEMTIME::default();
    unsafe { GetLocalTime(&mut time) };
    time
}

pub fn save_png((w, h): Point, rgba: &[u8]) -> Result<PathBuf, Box<dyn Error>> {
    let (save, file) = PendingSave::new("png")?;
    let mut output = BufWriter::new(file);
    let mut encoder = png::Encoder::new(&mut output, w, h);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(rgba)?;
    writer.finish()?;
    output.flush()?;
    drop(output);
    Ok(save.persist()?)
}

pub struct PendingSave {
    path: PathBuf,
    part: PathBuf,
    persisted: bool,
}

impl PendingSave {
    pub fn new(ext: &str) -> io::Result<(Self, File)> {
        let dir = screenshots_dir()?;
        Self::reserve(&dir, ext, local_time())
    }

    fn reserve(dir: &Path, ext: &str, time: SYSTEMTIME) -> io::Result<(Self, File)> {
        let stem = format!(
            "Aperture {:04}-{:02}-{:02} at {:02}.{:02}.{:02}",
            time.wYear, time.wMonth, time.wDay, time.wHour, time.wMinute, time.wSecond
        );
        for ordinal in 1.. {
            let name = if ordinal == 1 {
                format!("{stem}.{ext}")
            } else {
                format!("{stem} ({ordinal}).{ext}")
            };
            let path = dir.join(name);
            let part = path.with_extension(format!("{ext}.part"));
            let file = match OpenOptions::new().write(true).create_new(true).open(&part) {
                Ok(file) => file,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error),
            };
            let save = Self {
                path,
                part,
                persisted: false,
            };
            match save.path.symlink_metadata() {
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok((save, file)),
                result => {
                    drop(file);
                    result?;
                }
            }
        }
        unreachable!()
    }

    pub fn persist(mut self) -> io::Result<PathBuf> {
        let wide = |path: &Path| {
            path.as_os_str()
                .encode_wide()
                .chain([0])
                .collect::<Vec<_>>()
        };
        let part = self.part.canonicalize()?;
        let path = wide(&part.with_extension(""));
        let part = wide(&part);
        if unsafe { MoveFileExW(part.as_ptr(), path.as_ptr(), 0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        self.persisted = true;
        Ok(std::mem::take(&mut self.path))
    }
}

impl Drop for PendingSave {
    fn drop(&mut self) {
        if !self.persisted {
            let _ = fs::remove_file(&self.part);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_use_local_time_and_skip_finished_and_pending_names() {
        let dir = tempfile::tempdir().unwrap();
        let time = SYSTEMTIME {
            wYear: 2026,
            wMonth: 11,
            wDay: 27,
            wHour: 14,
            wMinute: 3,
            wSecond: 22,
            ..Default::default()
        };
        let reserve = |ext| PendingSave::reserve(dir.path(), ext, time).unwrap();
        let (first, mut file) = reserve("png");
        file.write_all(b"first").unwrap();
        drop(file);
        let first = first.persist().unwrap();
        assert_eq!(
            first,
            dir.path().join("Aperture 2026-11-27 at 14.03.22.png")
        );

        let (second, file) = reserve("png");
        drop(file);
        let (third, file) = reserve("png");
        drop(file);
        assert_eq!(
            third.persist().unwrap(),
            dir.path().join("Aperture 2026-11-27 at 14.03.22 (3).png")
        );
        assert_eq!(
            second.persist().unwrap(),
            dir.path().join("Aperture 2026-11-27 at 14.03.22 (2).png")
        );
        assert_eq!(fs::read(first).unwrap(), b"first");

        let (gif, file) = reserve("gif");
        drop(file);
        assert_eq!(
            gif.persist().unwrap(),
            dir.path().join("Aperture 2026-11-27 at 14.03.22.gif")
        );
    }
}
