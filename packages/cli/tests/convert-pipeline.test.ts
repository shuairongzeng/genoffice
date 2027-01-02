import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { run, tempDir, writeMinimalPdf } from './helpers'

describe('convert-pipeline CLI command', () => {
  it('supports whiteboard → slides/pptx/docx/md/outline and --dry-run', async () => {
    const dir = tempDir()
    const boardPath = join(dir, 'flow.board')
    writeFileSync(
      boardPath,
      JSON.stringify({
        format: 'genoffice-whiteboard',
        version: 2,
        title: 'Onboarding Workflow',
        pages: [
          {
            id: 'p1',
            name: 'Main Flow',
            shapes: [
              { id: 'n1', type: 'rectangle', x: 100, y: 100, width: 160, height: 60, color: '#dbeafe', text: 'Sign Up' },
              { id: 'n2', type: 'rectangle', x: 360, y: 100, width: 160, height: 60, color: '#bbf7d0', text: 'Verify Email' },
              { id: 'e1', type: 'arrow', x: 0, y: 0, width: 10, height: 10, color: '#334155', points: [{ x: 260, y: 130 }, { x: 360, y: 130 }], from: 'n1', to: 'n2', label: 'next' },
            ],
          },
        ],
      }),
      'utf8',
    )

    const dry = await run(['convert-pipeline', boardPath, '--format', 'pptx', '--dry-run', '--json'], { cwd: dir })
    expect(dry.code).toBe(0)
    expect(dry.json().detail.dry_run).toBe(true)
    expect(dry.json().detail.stats.nodes).toBe(2)
    expect(existsSync(join(dir, 'flow.pptx'))).toBe(false)

    const pptxOut = join(dir, 'out.pptx')
    const pptxRun = await run(['convert-pipeline', boardPath, '--format', 'pptx', '--out', pptxOut, '--json'], { cwd: dir })
    expect(pptxRun.code).toBe(0)
    expect(existsSync(pptxOut)).toBe(true)
    const pptxZip = await JSZip.loadAsync(readFileSync(pptxOut))
    expect(Object.keys(pptxZip.files).some((k) => k.startsWith('ppt/slides/slide'))).toBe(true)

    const docxOut = join(dir, 'out.docx')
    const docxRun = await run(['convert-pipeline', boardPath, '--format', 'docx', '--out', docxOut, '--json'], { cwd: dir })
    expect(docxRun.code).toBe(0)
    expect(existsSync(docxOut)).toBe(true)

    const mdOut = join(dir, 'out.md')
    const mdRun = await run(['convert-pipeline', boardPath, '--format', 'md', '--out', mdOut, '--json'], { cwd: dir })
    expect(mdRun.code).toBe(0)
    expect(readFileSync(mdOut, 'utf8')).toContain('Onboarding Workflow')

    // Idempotent overwrite with --force leaves zero .part files.
    const refuse = await run(['convert-pipeline', boardPath, '--format', 'md', '--out', mdOut, '--json'], { cwd: dir })
    expect(refuse.code).toBe(2)
    expect(refuse.json().error).toBe('output_exists')

    const rerun = await run(['convert-pipeline', boardPath, '--format', 'md', '--out', mdOut, '--force', '--json'], { cwd: dir })
    expect(rerun.code).toBe(0)
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([])
  })

  it('converts markdown → slides/outline and rejects traversal & bad options', async () => {
    const dir = tempDir()
    const mdPath = join(dir, 'notes.md')
    writeFileSync(mdPath, '# Release Notes\n\n## Highlights\n- Fast\n- Safe\n- Deterministic\n', 'utf8')

    const out = join(dir, 'notes.pptx')
    const ok = await run(['convert-pipeline', mdPath, '--format', 'slides', '--out', out, '--json'], { cwd: dir })
    expect(ok.code).toBe(0)
    expect(existsSync(out)).toBe(true)

    const escape = await run(
      ['convert-pipeline', mdPath, '--format', 'outline', '--out', '../outside.json', '--base-dir', dir, '--json'],
      { cwd: dir },
    )
    expect(escape.code).toBe(2)
    expect(escape.json().error).toBe('outside_allowed_roots')

    const badFmt = await run(['convert-pipeline', mdPath, '--format', 'xlsx', '--json'], { cwd: dir })
    expect(badFmt.code).toBe(1)
    expect(badFmt.json().error).toBe('unsupported')

    const badMax = await run(['convert-pipeline', mdPath, '--format', 'outline', '--max-slides', '999', '--json'], { cwd: dir })
    expect(badMax.code).toBe(1)
    expect(badMax.json().error).toBe('invalid_argument')
  })

  it('reports corrupt PDF and supports dry-run on minimal PDF', async () => {
    const dir = tempDir()
    const corruptPath = join(dir, 'corrupt.pdf')
    writeFileSync(corruptPath, 'not-a-pdf-file', 'utf8')
    const bad = await run(['convert-pipeline', corruptPath, '--format', 'xlsx', '--dry-run', '--json'], { cwd: dir })
    expect(bad.code).toBe(3)
    expect(bad.json().detail.pipeline_code).toBe('corrupt_pdf')

    const pdfPath = writeMinimalPdf(join(dir, 'simple.pdf'), 'No tables here')
    const ok = await run(['convert-pipeline', pdfPath, '--format', 'json', '--dry-run', '--json'], { cwd: dir })
    expect(ok.code).toBe(0)
    expect(ok.json().detail.stats.pages).toBe(1)
    expect(ok.json().detail.stats.tablesExtracted).toBe(0)
  })
})
