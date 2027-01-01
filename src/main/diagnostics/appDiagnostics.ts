import { app } from 'electron'
import { join } from 'node:path'
import { RotatingDiagnosticLog } from './diagnosticLog'

let sharedLog: RotatingDiagnosticLog | null = null

/** App-wide diagnostic log at `<userData>/logs/diagnostic.log` (max 5 MB, rotates). */
export function appDiagnosticLog(): RotatingDiagnosticLog {
  if (!sharedLog) sharedLog = new RotatingDiagnosticLog(join(app.getPath('userData'), 'logs'))
  return sharedLog
}

export { RotatingDiagnosticLog } from './diagnosticLog'
