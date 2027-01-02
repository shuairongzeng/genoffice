import { describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, fn)
    },
  },
}))

import { BUTLER_VOICE_HUD_CHANNELS, registerButlerVoiceHudIpc } from './butler-voice-hud-ipc'
import { createButlerVoiceContextClip } from './butler-voice-context-clip'

describe('butler-voice-hud-ipc', () => {
  it('throws on invalid previewClip options and enforces sender authorization', async () => {
    handlers.clear()
    const voiceClip = createButlerVoiceContextClip({
      readClipboardText: () => 'hello world',
    })
    const authorizedSender = { id: 1 } as never
    const unauthorizedSender = { id: 2 } as never

    registerButlerVoiceHudIpc({
      isAuthorizedSender: (wc) => wc === authorizedSender,
      voiceClip,
    })

    const previewHandler = handlers.get(BUTLER_VOICE_HUD_CHANNELS.clipPreview)!
    await expect(
      previewHandler({ sender: unauthorizedSender }, { enabled: true }),
    ).rejects.toThrow('Unauthorized')
    await expect(
      previewHandler({ sender: authorizedSender }, { enabled: 'yes' }),
    ).rejects.toThrow('Invalid butler clipboard preview options')
    await expect(
      previewHandler({ sender: authorizedSender }, null),
    ).rejects.toThrow('Invalid butler clipboard preview options')

    const valid = await previewHandler({ sender: authorizedSender }, { enabled: false })
    expect(valid).toMatchObject({ ok: false, enabled: false, reason: 'disabled' })
  })
})
