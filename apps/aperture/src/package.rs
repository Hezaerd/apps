use std::io;
use std::ptr::null_mut;
use std::thread;

use windows::Graphics::Capture::{GraphicsCaptureAccess, GraphicsCaptureAccessKind};
use windows::Security::Authorization::AppCapabilityAccess::AppCapabilityAccessStatus;
use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize};
use windows_sys::Win32::Foundation::{APPMODEL_ERROR_NO_PACKAGE, ERROR_INSUFFICIENT_BUFFER};
use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

pub(crate) fn has_identity() -> io::Result<bool> {
    let mut len = 0;
    match unsafe { GetCurrentPackageFullName(&mut len, null_mut()) } {
        APPMODEL_ERROR_NO_PACKAGE => Ok(false),
        ERROR_INSUFFICIENT_BUFFER => Ok(true),
        status => Err(io::Error::from_raw_os_error(status as i32)),
    }
}

pub(crate) fn in_mta<T>(
    work: impl FnOnce() -> windows::core::Result<T>,
) -> windows::core::Result<T> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let result = work();
    unsafe { RoUninitialize() };
    result
}

pub(crate) fn request_borderless_access() {
    let worker = thread::Builder::new()
        .name("aperture-borderless".into())
        .spawn(|| {
            let result = in_mta(|| {
                GraphicsCaptureAccess::RequestAccessAsync(GraphicsCaptureAccessKind::Borderless)?
                    .join()
            });
            match result {
                Ok(AppCapabilityAccessStatus::Allowed) => {
                    crate::log::log!("Aperture may capture without a border")
                }
                Ok(status) => crate::log::log!(
                    "Aperture captures will show a border. Windows refused borderless access: {status:?}"
                ),
                Err(error) => crate::log::log!(
                    "Aperture could not request borderless capture access: {error}"
                ),
            }
        });
    if let Err(error) = worker {
        crate::log::log!("Aperture could not start the borderless capture access request: {error}");
    }
}
