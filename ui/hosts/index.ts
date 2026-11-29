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
export { hostCapabilities, type HostCapabilities } from "./capabilities";
export {
  createHostTransportRegistry,
  type HostTransportDefaults,
  type HostTransportRegistry,
} from "./transports";
