//! Platform backend boundary for sidebar pet rendering.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(not(target_os = "macos"))]
mod unsupported;

#[cfg(target_os = "macos")]
pub(crate) use macos::register_components;

#[cfg(target_os = "macos")]
pub(super) use macos::surface;

#[cfg(not(target_os = "macos"))]
pub(super) use unsupported::surface;
