// IPC
export { registerBackendIpc, unregisterBackendIpc, resumeHomeCardSchedule } from "./backend.ipc";

// Service
export {
  backendService,
  buildPairingLink,
  clearPairingCodes,
  PAIRED_DEVICE_CHANNELS,
  PAIRED_DEVICE_COMMANDS,
} from "./backend.service";

// Repository (module-internal — not exported)

// Validation
export { parseDeviceName, parsePairDeviceInput } from "./backend.validation";

// DTOs
export type {
  BackendDescriptor,
  PairedDevice,
  PairedDeviceAccess,
  PairedDevicePlatform,
  CommandReceiptRecord,
  PairingCode,
  PairDeviceInput,
  PairDeviceResult,
} from "./backend.dto";
