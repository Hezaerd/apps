use std::error::Error;
use std::fs::{self, OpenOptions};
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
    let dir = screenshots_dir()?;
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos();
    let path = dir.join(format!("aperture-{stamp}.png"));
    let pending = path.with_extension("png.part");
    let file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&pending)?;
    let result = (|| {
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
        fs::rename(&pending, &path)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&pending);
    }
    result.map(|()| path)
}
