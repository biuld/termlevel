export {
  LOCAL_HOST_ID,
  groupHostId,
  isRemoteGroup,
  isRemoteHost,
  isRemoteSession,
  normalizeHostId,
  qualifyHostKey,
  remoteHostId,
  resolveTabHostId,
  sessionHostId,
  splitHostKey,
} from "./identity";
export {
  canCombineHosts,
  canJoinGroup,
  hostCapabilities,
  type HostCapabilities,
} from "./capabilities";
export { hostHomeDir } from "./home";
export {
  createHostTransportRegistry,
  type HostTransportDefaults,
  type HostTransportRegistry,
} from "./transports";
