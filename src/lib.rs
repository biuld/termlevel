//! Registration only. Session/process ownership and UI bindings live in their modules.

mod admission;
mod clipboard;
mod core_client;
mod dialog_keys;
mod files;
mod gestures;
mod git;
mod git_discovery;
mod git_ops;
mod hosts;
mod local_preview;
mod mermaid;
mod notifications;
mod paths;
mod pet_stage;
mod port_forward;
mod runtime;
mod search;
mod session_view;
mod sessions;
mod terminal;
mod transfer;

use nsh_core::prelude::*;

/// Native services available to the application UI.
#[native_module("termlevel/native")]
fn native(registry: &mut Registry) {
    #[cfg(all(debug_assertions, target_os = "macos"))]
    registry.module::<session_view::platform::NativeInputProbe>();
    registry
        // Fonts, Material icons, and their licenses are shipped and registered before layout.
        .assets(assets!())
        .module::<runtime::Runtime>()
        .module::<notifications::Notifications>()
        .module::<files::Files>()
        .module::<mermaid::Mermaid>()
        .module::<search::Search>()
        .module::<search::output::OutputSearch>()
        .module::<git::Git>()
        .module::<git::GitQueries>()
        .module::<git_discovery::GitDiscovery>()
        .module::<git_ops::GitOps>()
        .module::<hosts::Hosts>()
        .module::<pet_stage::Pets>()
        .module::<port_forward::PortForwards>()
        .module::<sessions::Sessions>()
        .module::<transfer::Transfers>()
        .register::<dialog_keys::DialogKeys>()
        .register::<dialog_keys::ResizeKeys>()
        .register::<session_view::ModifierGestures>()
        .register::<runtime::TerminalMetrics>()
        .register::<pet_stage::PetStage>()
        .register::<session_view::SessionTerminal>();
}

/// Register the app-owned AppKit renderer in development and packaged hosts.
#[cfg(target_os = "macos")]
#[native_components(macos)]
fn native_components(components: &nsh_platform_macos::Components) {
    session_view::platform::register_components(components);
    pet_stage::platform::register_components(components);
}
