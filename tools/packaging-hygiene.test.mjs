import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

describe('packaging & build hygiene invariants', () => {
  it('guards OCR helper extraResources strictly per platform in electron-builder.cjs', () => {
    const configPath = resolve(REPO_ROOT, 'apps/shell/electron-builder.cjs')
    const config = require(configPath)
    const topSources = (config.extraResources ?? []).map((e) => e.from)
    const macSources = (config.mac?.extraResources ?? []).map((e) => e.from)
    const winSources = (config.win?.extraResources ?? []).map((e) => e.from)
    const linuxSources = (config.linux?.extraResources ?? []).map((e) => e.from)

    assert.equal(
      topSources.some((f) => f.includes('vision-ocr')),
      false,
      'vision-ocr must not be in top-level extraResources',
    )
    assert.equal(
      topSources.some((f) => f.includes('win-ocr.exe')),
      false,
      'win-ocr.exe must not be in top-level extraResources',
    )
    assert.equal(
      macSources.some((f) => f.includes('vision-ocr')),
      true,
      'vision-ocr must remain in mac.extraResources',
    )
    assert.equal(
      macSources.some((f) => f.includes('win-ocr.exe')),
      false,
      'win-ocr.exe must not be in mac.extraResources',
    )
    assert.equal(
      winSources.some((f) => f.includes('win-ocr.exe')),
      true,
      'win-ocr.exe must be in win.extraResources',
    )
    assert.equal(
      winSources.some((f) => f.includes('vision-ocr')),
      false,
      'vision-ocr must not be in win.extraResources',
    )
    assert.equal(
      linuxSources.some((f) => f.includes('vision-ocr') || f.includes('win-ocr')),
      false,
      'linux.extraResources must not include mac/win OCR helpers',
    )
  })

  it('keeps apps/docs/src/renderer/font-resolve.ts free of import.meta for CJS esbuild hygiene', () => {
    const src = readFileSync(resolve(REPO_ROOT, 'apps/docs/src/renderer/font-resolve.ts'), 'utf8')
    const codeOnly = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    assert.equal(
      /\bimport\.meta\b/.test(codeOnly),
      false,
      'font-resolve.ts must not reference import.meta in executable code',
    )
  })
})
