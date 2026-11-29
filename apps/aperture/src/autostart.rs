use std::io;
use std::ptr::{null, null_mut};
use std::sync::mpsc::{self, Sender};
use std::thread;

use windows::ApplicationModel::{StartupTask, StartupTaskState};
use windows::core::HSTRING;
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
use windows_sys::core::w;

use crate::log::log;
use crate::package;

const TASK_ID: &str = "ApertureStartup";

enum Autostart {
    Registry(winshell::Autostart),
    Package(StartupTask),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Startup {
    #[default]
    Off,
    On,
    Locked {
        on: bool,
    },
}

impl Startup {
    pub(crate) fn enabled(self) -> bool {
        matches!(self, Self::On | Self::Locked { on: true })
    }
}

impl TryFrom<StartupTaskState> for Startup {
    type Error = io::Error;

    fn try_from(state: StartupTaskState) -> io::Result<Self> {
        match state {
            StartupTaskState::Disabled => Ok(Self::Off),
            StartupTaskState::Enabled => Ok(Self::On),
            StartupTaskState::DisabledByUser | StartupTaskState::DisabledByPolicy => {
                Ok(Self::Locked { on: false })
            }
            StartupTaskState::EnabledByPolicy => Ok(Self::Locked { on: true }),
            _ => Err(io::Error::other(format!(
                "unknown startup task state {state:?}"
            ))),
        }
    }
}

impl Autostart {
    fn open(packaged: bool) -> windows::core::Result<Self> {
        if packaged {
            let task = StartupTask::GetAsync(&HSTRING::from(TASK_ID))?.join()?;
            Ok(Self::Package(task))
        } else {
            Ok(Self::Registry(winshell::Autostart::new("Aperture")))
        }
    }

    fn state(&self) -> io::Result<Startup> {
        match self {
            Self::Registry(entry) => Ok(if entry.enabled() {
                Startup::On
            } else {
                Startup::Off
            }),
            Self::Package(task) => task.State().map_err(io::Error::other)?.try_into(),
        }
    }

    fn toggle(&self) -> io::Result<()> {
        match (self, self.state()?) {
            (_, Startup::Locked { .. }) => open_startup_settings(),
            (Self::Registry(entry), state) => entry.set(!state.enabled()),
            (Self::Package(task), Startup::On) => task.Disable().map_err(io::Error::other),
            (Self::Package(task), Startup::Off) => {
                let state = task.RequestEnableAsync().and_then(|request| request.join());
                match Startup::try_from(state.map_err(io::Error::other)?)? {
                    Startup::On => Ok(()),
                    Startup::Locked { .. } => open_startup_settings(),
                    Startup::Off => Err(io::Error::other("Windows left the startup task disabled")),
                }
            }
        }
    }
}

pub(crate) fn watch(
    packaged: bool,
    publish: impl Fn(Startup) + Send + 'static,
) -> io::Result<Sender<()>> {
    let (toggle, requests) = mpsc::channel();
    thread::Builder::new()
        .name("aperture-autostart".into())
        .spawn(move || {
            let result = package::in_mta(|| {
                let autostart = Autostart::open(packaged)?;
                let refresh = || match autostart.state() {
                    Ok(state) => publish(state),
                    Err(error) => log!("Aperture could not read Start with Windows: {error}"),
                };
                refresh();
                for () in requests {
                    if let Err(error) = autostart.toggle() {
                        log!("Aperture could not change Start with Windows: {error}");
                    }
                    refresh();
                }
                Ok(())
            });
            if let Err(error) = result {
                log!("Aperture could not initialize Start with Windows: {error}");
            }
        })?;
    Ok(toggle)
}

fn open_startup_settings() -> io::Result<()> {
    log!("Aperture startup is controlled by Windows. Opening Startup apps settings.");
    let status = unsafe {
        ShellExecuteW(
            null_mut(),
            w!("open"),
            w!("ms-settings:startupapps"),
            null(),
            null(),
            SW_SHOWNORMAL,
        )
    } as isize;
    if status <= 32 {
        return Err(io::Error::other(format!(
            "could not open Startup apps settings ({status})"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manifest_registers_the_startup_task_aperture_opens() {
        let manifest = include_str!("../installer/AppxManifest.xml.in");
        let (_, element) = manifest.split_once("<uap5:StartupTask ").unwrap();
        let (attributes, _) = element.split_once('>').unwrap();
        let task_id = format!("TaskId=\"{TASK_ID}\"");
        assert!(attributes.split_whitespace().any(|attr| attr == task_id));
    }

    #[test]
    fn startup_task_states_distinguish_checked_and_locked_entries() {
        for (state, expected) in [
            (StartupTaskState::Disabled, Startup::Off),
            (StartupTaskState::Enabled, Startup::On),
            (
                StartupTaskState::DisabledByUser,
                Startup::Locked { on: false },
            ),
            (
                StartupTaskState::DisabledByPolicy,
                Startup::Locked { on: false },
            ),
            (
                StartupTaskState::EnabledByPolicy,
                Startup::Locked { on: true },
            ),
        ] {
            assert_eq!(Startup::try_from(state).unwrap(), expected);
        }
    }
}
