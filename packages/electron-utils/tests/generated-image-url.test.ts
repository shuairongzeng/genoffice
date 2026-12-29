import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  GENERATED_IMAGE_DIR,
  GENERATED_IMAGE_URL_PREFIX,
  generatedImageDisplayUrl,
  resolveGeneratedImageFile,
} from '../src/index'

const UUID = '12345678-1234-4abc-8def-1234567890ab'

describe('generated image same-origin URL helpers', () => {
  it('rewrites valid file:// generated image URLs to same-origin paths', () => {
    expect(generatedImageDisplayUrl(`file:///tmp/genoffice-ai-images/${UUID}.png`)).toBe(
      `${GENERATED_IMAGE_URL_PREFIX}${UUID}.png`,
    )
    expect(generatedImageDisplayUrl(`file:///C:/Users/me/genoffice-ai-images/${UUID}.webp`)).toBe(
      `${GENERATED_IMAGE_URL_PREFIX}${UUID}.webp`,
    )
  })

  it('leaves unrelated, malformed, or traversal file:// URLs unchanged', () => {
    const http = 'https://example.com/a.png'
    expect(generatedImageDisplayUrl(http)).toBe(http)
    expect(generatedImageDisplayUrl('file:///tmp/genoffice-ai-images/../../etc/passwd')).toBe(
      'file:///tmp/genoffice-ai-images/../../etc/passwd',
    )
    expect(generatedImageDisplayUrl('file://%zz')).toBe('file://%zz')
    expect(generatedImageDisplayUrl(`file:///tmp/other/${UUID}.png`)).toBe(
      `file:///tmp/other/${UUID}.png`,
    )
  })

  it('resolves valid same-origin UUID image requests inside GENERATED_IMAGE_DIR only', () => {
    const hit = resolveGeneratedImageFile(
      `genoffice-app://slides${GENERATED_IMAGE_URL_PREFIX}${UUID}.png`,
    )
    expect(hit).toBe(resolve(GENERATED_IMAGE_DIR, `${UUID}.png`))
    expect(
      resolveGeneratedImageFile(
        `genoffice-app://slides${GENERATED_IMAGE_URL_PREFIX}../secret.png`,
      ),
    ).toBeNull()
    expect(
      resolveGeneratedImageFile(
        `genoffice-app://slides${GENERATED_IMAGE_URL_PREFIX}${UUID}.svg`,
      ),
    ).toBeNull()
    expect(
      resolveGeneratedImageFile(
        `genoffice-app://slides${GENERATED_IMAGE_URL_PREFIX}%zz`,
      ),
    ).toBeNull()
    expect(
      resolveGeneratedImageFile(`https://slides${GENERATED_IMAGE_URL_PREFIX}${UUID}.png`),
    ).toBeNull()
  })
})
