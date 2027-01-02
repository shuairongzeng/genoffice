/**
 * Main-process Windows SAPI PowerShell speech synthesis bridge with strict
 * command-injection immunity, bounded timeouts, single-flight lock hygiene, and
 * PID-scoped child-process termination (never global `taskkill /IM`).
 */

import { spawn, type ChildProcess } from 'node:child_process'

import type {
  ButlerSapiSpeakRequest,
  ButlerSapiSpeakResult,
} from '../../shared/butler-voice-hud-api'
import {
  buildSafeSapiSpawnSpec,
  sanitizeOfflineSpeechText,
  type SapiSpawnSpec,
} from '../../renderer/src/butler-voice-offline'

const DEFAULT_SAPI_TIMEOUT_MS = 20_000
const MIN_SAPI_TIMEOUT_MS = 1_000
const MAX_SAPI_TIMEOUT_MS = 45_000

export interface ButlerSapiSpawnedProcess {
  readonly pid?: number
  kill(signal?: NodeJS.Signals | number): boolean
  on(event: 'exit', listener: (code: number | null) => void): this
  on(event: 'error', listener: (err: Error) => void): this
  once?(event: 'exit' | 'error', listener: (...args: never[]) => void): this
}

export interface ButlerSapiBridgeDeps {
  readonly platform?: NodeJS.Platform
  readonly spawnImpl?: (
    command: string,
    args: readonly string[],
    opts: { shell: false; windowsHide: true; stdio: 'ignore' },
  ) => ButlerSapiSpawnedProcess
  readonly killTreeImpl?: (pid: number) => void
  readonly defaultMuted?: boolean
}

export interface ButlerSapiBridge {
  speak(req: ButlerSapiSpeakRequest): Promise<ButlerSapiSpeakResult>
  stop(requestId?: string): boolean
  isActive(): boolean
  getActivePid(): number | null
  dispose(): void
}

function clampTimeoutMs(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SAPI_TIMEOUT_MS
  return Math.min(MAX_SAPI_TIMEOUT_MS, Math.max(MIN_SAPI_TIMEOUT_MS, Math.round(value)))
}

function defaultKillProcessTree(pid: number, platform: NodeJS.Platform): void {
  if (!Number.isInteger(pid) || pid <= 0) return
  if (platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/T', '/F', '/PID', String(pid)], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
      })
      killer.unref?.()
    } catch {
      // Fallback to direct handle kill already invoked by caller.
    }
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // Process may already have exited.
    }
  }
}

interface ActiveSapiJob {
  readonly requestId: string
  readonly proc: ButlerSapiSpawnedProcess
  readonly timer: ReturnType<typeof setTimeout>
  cancelled: boolean
  timedOut: boolean
  settled: boolean
  finish: (result: ButlerSapiSpeakResult) => void
}

/**
 * Create a single-flight Windows SAPI synthesis bridge.
 *
 * Security invariants:
 * - Always invokes `powershell.exe` with `shell: false` and `-EncodedCommand`.
 * - Speech payload is UTF-16LE Base64 decoded inside a fixed static script so
 *   quotes, backticks, `$()`, pipes, semicolons, and newlines cannot execute.
 * - Cancelling or timing out kills strictly the spawned child PID tree.
 */
export function createButlerSapiBridge(deps: ButlerSapiBridgeDeps = {}): ButlerSapiBridge {
  const platform = deps.platform ?? process.platform
  const spawnImpl =
    deps.spawnImpl ??
    ((command, args, opts) =>
      spawn(command, [...args], opts) as ChildProcess as ButlerSapiSpawnedProcess)
  const killTree = deps.killTreeImpl ?? ((pid: number) => defaultKillProcessTree(pid, platform))

  let activeJob: ActiveSapiJob | null = null
  let disposed = false

  const terminateJob = (job: ActiveSapiJob, kind: 'cancel' | 'timeout'): void => {
    if (job.settled) return
    if (kind === 'cancel') job.cancelled = true
    if (kind === 'timeout') job.timedOut = true
    clearTimeout(job.timer)
    if (typeof job.proc.pid === 'number' && job.proc.pid > 0) {
      killTree(job.proc.pid)
    }
    try {
      job.proc.kill('SIGKILL')
    } catch {
      // Process may already be gone.
    }
    if (activeJob === job) activeJob = null
    job.finish({
      ok: false,
      requestId: job.requestId,
      cancelled: job.cancelled,
      timedOut: job.timedOut,
      error: kind === 'timeout' ? 'SAPI speech synthesis timed out' : 'SAPI speech synthesis cancelled',
    })
  }

  const stop = (requestId?: string): boolean => {
    if (!activeJob) return false
    if (requestId !== undefined && activeJob.requestId !== requestId) return false
    terminateJob(activeJob, 'cancel')
    return true
  }

  return {
    speak(req: ButlerSapiSpeakRequest): Promise<ButlerSapiSpeakResult> {
      if (disposed) {
        return Promise.resolve({
          ok: false,
          requestId: req.requestId,
          cancelled: true,
          error: 'SAPI bridge disposed',
        })
      }

      const sanitized = sanitizeOfflineSpeechText(req.text)
      if (!sanitized) {
        return Promise.resolve({
          ok: true,
          requestId: req.requestId,
          muted: true,
          exitCode: 0,
        })
      }

      // Single-flight preemption: cancel any previous child before spawning anew.
      stop()

      if (req.muted || deps.defaultMuted) {
        return Promise.resolve({
          ok: true,
          requestId: req.requestId,
          muted: true,
          exitCode: 0,
        })
      }

      if (platform !== 'win32' && !deps.spawnImpl) {
        return Promise.resolve({
          ok: false,
          requestId: req.requestId,
          error: 'Windows SAPI bridge is only available on win32',
        })
      }

      const spec: SapiSpawnSpec = buildSafeSapiSpawnSpec(sanitized, {
        rate: req.rate,
        voiceName: req.voiceName,
      })
      const timeoutMs = clampTimeoutMs(req.timeoutMs)

      return new Promise<ButlerSapiSpeakResult>((resolve) => {
        let proc: ButlerSapiSpawnedProcess
        try {
          proc = spawnImpl(spec.command, spec.args, {
            shell: false,
            windowsHide: true,
            stdio: 'ignore',
          })
        } catch (err) {
          resolve({
            ok: false,
            requestId: req.requestId,
            error: err instanceof Error ? err.message : String(err),
          })
          return
        }

        const finish = (result: ButlerSapiSpeakResult): void => {
          if (job.settled) return
          job.settled = true
          clearTimeout(job.timer)
          if (activeJob === job) activeJob = null
          resolve(result)
        }

        const timer = setTimeout(() => {
          terminateJob(job, 'timeout')
        }, timeoutMs)
        timer.unref?.()

        const job: ActiveSapiJob = {
          requestId: req.requestId,
          proc,
          timer,
          cancelled: false,
          timedOut: false,
          settled: false,
          finish,
        }
        activeJob = job

        proc.on('error', (err) => {
          finish({
            ok: false,
            requestId: req.requestId,
            cancelled: job.cancelled,
            timedOut: job.timedOut,
            error: err.message || 'Failed to launch PowerShell SAPI process',
          })
        })

        proc.on('exit', (code) => {
          if (job.cancelled || job.timedOut) return
          finish({
            ok: code === 0,
            requestId: req.requestId,
            exitCode: code,
            ...(code === 0 ? {} : { error: `SAPI exited with code ${code ?? 'null'}` }),
          })
        })
      })
    },

    stop,

    isActive(): boolean {
      return activeJob !== null
    },

    getActivePid(): number | null {
      return activeJob && typeof activeJob.proc.pid === 'number' ? activeJob.proc.pid : null
    },

    dispose(): void {
      disposed = true
      stop()
    },
  }
}
