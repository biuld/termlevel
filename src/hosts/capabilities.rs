//! Host capability model distinguishing local desktop actions from daemon-side
//! capabilities advertised by local or remote `termleveld` instances.

use crate::core_client::CoreClient;

/// Capability flags for a host or session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct HostCapabilities {
    /// True when the target runs on the local macOS host (`"local"`).
    pub(crate) is_local: bool,
    /// True when Finder reveal / local open-path actions are valid for paths on this host.
    pub(crate) can_reveal_in_finder: bool,
    /// True when local external editors (System default, Zed, custom argv) can open paths directly.
    pub(crate) can_open_local_editor: bool,
    /// True when the native macOS open-file dialog can pick files directly for this host.
    pub(crate) can_pick_local_file: bool,
    /// True when local Finder file drops (OSC 72 / pasted local paths) apply to this host.
    pub(crate) can_accept_local_file_drop: bool,
    /// True when the connected daemon advertises `FilesService.ProbeLinkPaths`.
    pub(crate) supports_link_probe: bool,
    /// True when the connected remote daemon advertises direct TCP port forwarding.
    pub(crate) supports_port_forward: bool,
}

impl HostCapabilities {
    pub(crate) fn from_flags(
        is_local: bool,
        supports_link_probe: bool,
        supports_port_forward: bool,
    ) -> Self {
        Self {
            is_local,
            can_reveal_in_finder: is_local,
            can_open_local_editor: is_local,
            can_pick_local_file: is_local,
            can_accept_local_file_drop: is_local,
            supports_link_probe,
            supports_port_forward: !is_local && supports_port_forward,
        }
    }

    pub(crate) fn for_client(client: &CoreClient) -> Self {
        Self::from_flags(
            client.is_local(),
            client.has_capability("link-probe"),
            client.has_capability("port-forward"),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_and_remote_capabilities_separate_desktop_actions() {
        let local = HostCapabilities::from_flags(true, true, true);
        assert!(local.is_local);
        assert!(local.can_reveal_in_finder);
        assert!(local.can_open_local_editor);
        assert!(local.can_pick_local_file);
        assert!(local.can_accept_local_file_drop);
        assert!(local.supports_link_probe);
        assert!(!local.supports_port_forward);

        let remote = HostCapabilities::from_flags(false, true, true);
        assert!(!remote.is_local);
        assert!(!remote.can_reveal_in_finder);
        assert!(!remote.can_open_local_editor);
        assert!(!remote.can_pick_local_file);
        assert!(!remote.can_accept_local_file_drop);
        assert!(remote.supports_link_probe);
        assert!(remote.supports_port_forward);

        let legacy_remote = HostCapabilities::from_flags(false, false, false);
        assert!(!legacy_remote.supports_link_probe);
        assert!(!legacy_remote.supports_port_forward);
    }
}
