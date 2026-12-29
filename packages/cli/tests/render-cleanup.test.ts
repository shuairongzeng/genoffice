import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../src/formats/slide-spec', () => ({
  forEachRasterizedPage: async (
    _bytes: Uint8Array,
    _scale: number,
    onPage: (page: { index: number; png: Uint8Array; width: number; height: number }) => void,
  ) => {
    onPage({ index: 0, png: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), width: 10, height: 10 })
    throw new Error('simulated page 2 failure')
  },
}))

import { renderToPngs } from '../src/formats/render'
import { tempDir, writeMinimalPdf } from './helpers'

describe('renderToPngs cleanup on mid-flight page failure', () => {
  it('removes written PNGs and newly created nested empty output dirs when page 2 fails', async () => {
    const dir = tempDir()
    const pdf = writeMinimalPdf(join(dir, 'two.pdf'), ['one', 'two'])
    const nested = join(dir, 'new-parent', 'shots')
    await expect(
      renderToPngs(
        pdf,
        { cwd: dir, env: process.env },
        { outDir: nested, scale: 1, log: () => {} },
      ),
    ).rejects.toThrow('simulated page 2 failure')
    expect(existsSync(join(nested, 'two-01.png'))).toBe(false)
    expect(existsSync(nested)).toBe(false)
    expect(existsSync(join(dir, 'new-parent'))).toBe(false)
  })

  it('removes written PNGs but preserves a pre-existing output directory and its files', async () => {
    const dir = tempDir()
    const pdf = writeMinimalPdf(join(dir, 'two.pdf'), ['one', 'two'])
    const existing = join(dir, 'existing')
    mkdirSync(existing, { recursive: true })
    const keep = join(existing, 'keep.txt')
    writeFileSync(keep, 'stay')
    await expect(
      renderToPngs(
        pdf,
        { cwd: dir, env: process.env },
        { outDir: existing, scale: 1, log: () => {} },
      ),
    ).rejects.toThrow('simulated page 2 failure')
    expect(existsSync(join(existing, 'two-01.png'))).toBe(false)
    expect(existsSync(existing)).toBe(true)
    expect(existsSync(keep)).toBe(true)
  })

  it('preserves a pre-existing target PNG when page 2 fails (atomic .part rename)', async () => {
    const dir = tempDir()
    const pdf = writeMinimalPdf(join(dir, 'two.pdf'), ['one', 'two'])
    const existing = join(dir, 'existing-png')
    mkdirSync(existing, { recursive: true })
    const prior = join(existing, 'two-01.png')
    writeFileSync(prior, 'prior-bytes')
    await expect(
      renderToPngs(
        pdf,
        { cwd: dir, env: process.env },
        { outDir: existing, scale: 1, log: () => {} },
      ),
    ).rejects.toThrow('simulated page 2 failure')
    const { readFileSync, readdirSync } = await import('node:fs')
    expect(readFileSync(prior, 'utf8')).toBe('prior-bytes')
    expect(readdirSync(existing)).toEqual(['two-01.png'])
  })
})
