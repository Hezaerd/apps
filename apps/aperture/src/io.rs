use std::error::Error;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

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

pub fn screenshots_dir() -> io::Result<PathBuf> {
    let profile = std::env::var_os("USERPROFILE")
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "USERPROFILE is missing"))?;
    let dir = PathBuf::from(profile).join("Pictures").join("aperture");
    fs::create_dir_all(&dir)?;
    Ok(dir)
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
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(io::Error::other)?
            .as_nanos();
        let path = dir.join(format!("aperture-{stamp}.{ext}"));
        let part = path.with_extension(format!("{ext}.part"));
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&part)?;
        Ok((
            Self {
                path,
                part,
                persisted: false,
            },
            file,
        ))
    }

    pub fn persist(mut self) -> io::Result<PathBuf> {
        fs::rename(&self.part, &self.path)?;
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
