// Compatibility barrel re-exporting daemon PID, lock, IPC, and private-fs helpers.
export { ensurePrivateDir, ensurePrivateFile } from '../private-fs.mjs'
export {
  pidFile,
  isPidAlive,
  readPid,
  writePid,
  clearPid,
  describeProcess,
  looksLikeServe,
} from './pid.mjs'
export {
  lockFile,
  inspectServeLock,
  isServeLockHeld,
  acquireServeLock,
} from './lock.mjs'
export {
  controlEndpointFor,
  startControlServer,
  queryControlServer,
} from './ipc.mjs'
