#![cfg(windows)]

mod autostart;
mod taskbar;

pub use autostart::Autostart;
pub use taskbar::{Mark, Taskbar};
