/**
 * Atomic file writer enforcing owner-only (`0o600`) permissions for sensitive
 * Butler persistence stores (memories, autopilot schedules/history, active
 * document context settings). Leaves the destination untouched on failure.
 */

import { randomBytes } from 'node:crypto'
import { chmod, mkdir, open, rename, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY'])
const TOLERATED_SYNC_CODES = new Set(['EPERM', 'EACCES', 'EBUSY', 'EINVAL', 'ENOSYS'])
const RENAME_RETRIES = 4
const SECURE_FILE_MODE = 0o600

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fsyncPath(targetPath: string, tolerateAll = false): Promise<void> {
  const tolerated = (error: unknown) =>
    tolerateAll || TOLERATED_SYNC_CODES.has((error as NodeJS.ErrnoException).code ?? '')
  let handle
  try {
    handle = await open(targetPath, 'r')
  } catch (error) {
    if (tolerated(error)) return
    throw error
  }
  try {
    await handle.sync()
  } catch (error) {
    if (!tolerated(error)) throw error
  } finally {
    await handle.close()
  }
}

/**
 * Write UTF-8 bytes atomically via a same-directory temp file with `0o600`
 * mode, fsync, and rename with Windows AV/lock retries.
 */
export async function atomicWriteSecureFile(
  filePath: string,
  data: Uint8Array | string,
): Promise<void> {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true })
  const tmp = join(dir, `.${basename(filePath)}.${randomBytes(6).toString('hex')}.tmp`)
  const payload = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
  try {
    await writeFile(tmp, payload, { mode: SECURE_FILE_MODE })
    // Enforce mode explicitly in case process umask widened or modified permissions.
    await chmod(tmp, SECURE_FILE_MODE).catch(() => {})
    await fsyncPath(tmp)
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(tmp, filePath)
        await chmod(filePath, SECURE_FILE_MODE).catch(() => {})
        if (process.platform !== 'win32') await fsyncPath(dir, true)
        return
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? ''
        if (!RETRYABLE_RENAME_CODES.has(code) || attempt >= RENAME_RETRIES) throw error
        await sleep(50 * 2 ** attempt)
      }
    }
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}
