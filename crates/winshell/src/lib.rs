#![cfg(windows)]
#![doc = include_str!("../README.md")]

mod autostart;
mod taskbar;

pub use autostart::Autostart;
pub use taskbar::{Mark, Taskbar};
