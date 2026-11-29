mod image;
mod pipeline;
mod winml;

#[cfg(test)]
mod tests;

use std::fmt;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::thread;
use std::time::Duration;

use crate::log::log;
use crate::shot::{Point, Rect};
use pipeline::Engine;
use winml::{Apartment, Device};

const IDLE: Duration = Duration::from_secs(120);

#[derive(Debug)]
pub struct Line {
    pub text: String,
    pub rect: Rect,
}

#[derive(Debug)]
pub enum Error {
    InvalidImage,
    StartWorker(std::io::Error),
    WorkerPanicked,
    Model {
        operation: &'static str,
        source: windows::core::Error,
    },
    Output(&'static str),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidImage => f.write_str("invalid OCR image dimensions or RGBA length"),
            Self::StartWorker(source) => write!(f, "start OCR worker: {source}"),
            Self::WorkerPanicked => f.write_str("OCR worker panicked"),
            Self::Model { operation, source } => write!(f, "{operation}: {source}"),
            Self::Output(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::StartWorker(source) => Some(source),
            Self::Model { source, .. } => Some(source),
            _ => None,
        }
    }
}

type Done = Box<dyn FnOnce(Result<Vec<Line>, Error>) + Send>;

struct Job {
    size: Point,
    rgba: Vec<u8>,
    done: Done,
}

struct Worker {
    sender: Mutex<Option<Sender<Job>>>,
    device: Device,
}

#[derive(Clone)]
pub struct Reader(Arc<Worker>);

impl Reader {
    pub fn shared() -> Self {
        static WORKER: OnceLock<Reader> = OnceLock::new();
        WORKER
            .get_or_init(|| Self::with_device(Device::Auto))
            .clone()
    }

    fn with_device(device: Device) -> Self {
        Self(Arc::new(Worker {
            sender: Mutex::new(None),
            device,
        }))
    }

    pub fn warm(&self) {
        let mut sender = self.0.sender.lock().unwrap();
        if sender.is_none() {
            match self.0.start() {
                Ok(active) => *sender = Some(active),
                Err(error) => {
                    drop(sender);
                    log!("ocr {error}");
                }
            }
        }
    }

    pub fn read(
        &self,
        size: Point,
        rgba: Vec<u8>,
        done: impl FnOnce(Result<Vec<Line>, Error>) + Send + 'static,
    ) {
        let mut job = Job {
            size,
            rgba,
            done: Box::new(done),
        };
        let mut sender = self.0.sender.lock().unwrap();
        if let Some(active) = &*sender {
            match active.send(job) {
                Ok(()) => return,
                Err(failed) => job = failed.0,
            }
        }
        let (done, error) = match self.0.start() {
            Ok(active) => match active.send(job) {
                Ok(()) => {
                    *sender = Some(active);
                    return;
                }
                Err(failed) => (failed.0.done, Error::WorkerPanicked),
            },
            Err(error) => (job.done, error),
        };
        *sender = None;
        drop(sender);
        if matches!(error, Error::StartWorker(_)) {
            log!("ocr {error}");
        }
        complete(done, Err(error));
    }
}

impl Worker {
    fn start(self: &Arc<Self>) -> Result<Sender<Job>, Error> {
        let (tx, rx) = mpsc::channel();
        let worker = Arc::downgrade(self);
        let device = self.device;
        thread::Builder::new()
            .name("aperture-ocr".into())
            .spawn(move || {
                let apartment = Apartment::new();
                run(worker, rx, || {
                    apartment.as_ref().map_err(Clone::clone)?;
                    let mut engine = Engine::load(device)?;
                    Ok(move |size, rgba| engine.read(size, rgba))
                });
            })
            .map_err(Error::StartWorker)?;
        Ok(tx)
    }
}

fn run<F>(
    worker: Weak<Worker>,
    receiver: Receiver<Job>,
    load: impl Fn() -> windows::core::Result<F>,
) where
    F: FnMut(Point, Vec<u8>) -> Result<Vec<Line>, Error>,
{
    let load = || {
        let result = load();
        if let Err(error) = &result {
            log!("ocr load failed: {error}");
        }
        result
    };
    let mut engine = catch_unwind(AssertUnwindSafe(&load)).ok();
    loop {
        let job = match receiver.recv_timeout(IDLE) {
            Ok(job) => job,
            Err(RecvTimeoutError::Disconnected) => break,
            Err(RecvTimeoutError::Timeout) => {
                engine = None;
                let Some(worker) = worker.upgrade() else {
                    break;
                };
                let mut sender = worker.sender.lock().unwrap();
                match receiver.try_recv() {
                    Ok(job) => job,
                    Err(_) => {
                        *sender = None;
                        return;
                    }
                }
            }
        };
        let Job { size, rgba, done } = job;
        let result = catch_unwind(AssertUnwindSafe(|| match engine.get_or_insert_with(load) {
            Ok(read) => read(size, rgba),
            Err(error) => Err(Error::Model {
                operation: "load OCR models",
                source: error.clone(),
            }),
        }));
        let result = match result {
            Ok(result) => result,
            Err(_) => {
                engine = None;
                Err(Error::WorkerPanicked)
            }
        };
        if let Err(error) = &result {
            log!("ocr image={}x{} failed: {error}", size.0, size.1);
        }
        complete(done, result);
    }
}

fn complete(done: Done, result: Result<Vec<Line>, Error>) {
    if catch_unwind(AssertUnwindSafe(|| done(result))).is_err() {
        log!("ocr completion callback panicked");
    }
}

pub fn text(lines: &[Line]) -> String {
    let mut lines: Vec<_> = lines
        .iter()
        .filter(|line| !line.text.trim().is_empty())
        .collect();
    lines.sort_by_key(|line| (center_y(line.rect), line.rect.min.0));
    let mut output = String::new();
    let mut pending = lines.as_mut_slice();
    while let Some((first, rest)) = pending.split_first() {
        let row_center = center_y(first.rect);
        let row_height = first.rect.size().1;
        let count = 1 + rest
            .iter()
            .take_while(|line| {
                center_y(line.rect) - row_center <= row_height.min(line.rect.size().1) / 2
            })
            .count();
        let (row, rest) = pending.split_at_mut(count);
        row.sort_by_key(|line| line.rect.min.0);
        if !output.is_empty() {
            output.push('\n');
        }
        for (i, line) in row.iter().enumerate() {
            if i != 0 {
                output.push(' ');
            }
            output.push_str(line.text.trim());
        }
        pending = rest;
    }
    output
}

fn center_y(rect: Rect) -> u32 {
    rect.min.1 + rect.size().1 / 2
}
