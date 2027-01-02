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

  it('handles cyclic boards, 100KB single-heading markdown, empty markdown, and CJK/RTL idempotency', async () => {
    const dir = tempDir()
    const cyclicPath = join(dir, 'cycle.json')
    writeFileSync(
      cyclicPath,
      JSON.stringify({
        title: 'خطة دورة 周期评审 🚀',
        nodes: [
          { id: 'a', text: 'Draft 起草' },
          { id: 'b', text: 'Review 评审' },
          { id: 'c', text: 'Fix 修复' },
        ],
        edges: [
          { from: 'a', to: 'b', label: 'send' },
          { from: 'b', to: 'c', label: 'reject' },
          { from: 'c', to: 'a', label: 'retry' },
        ],
      }),
      'utf8',
    )

    const cycSlides = await run(['convert-pipeline', cyclicPath, '--format', 'outline', '--dry-run', '--json'], { cwd: dir })
    expect(cycSlides.code).toBe(0)
    expect(cycSlides.json().detail.stats.cyclesDetected).toBeGreaterThanOrEqual(1)

    const docx1 = join(dir, 'cycle1.docx')
    const docx2 = join(dir, 'cycle2.docx')
    expect((await run(['convert-pipeline', cyclicPath, '--format', 'docx', '--out', docx1, '--json'], { cwd: dir })).code).toBe(0)
    expect((await run(['convert-pipeline', cyclicPath, '--format', 'docx', '--out', docx2, '--json'], { cwd: dir })).code).toBe(0)
    const z1 = await JSZip.loadAsync(readFileSync(docx1))
    const z2 = await JSZip.loadAsync(readFileSync(docx2))
    const xml1 = await z1.file('word/document.xml')!.async('string')
    const xml2 = await z2.file('word/document.xml')!.async('string')
    expect(xml1).toBe(xml2)
    expect(xml1).toContain('<w:bidi/>')

    const emptyMd = join(dir, 'empty.md')
    writeFileSync(emptyMd, '   \n\n', 'utf8')
    const emptyRes = await run(['convert-pipeline', emptyMd, '--format', 'outline', '--dry-run', '--json'], { cwd: dir })
    expect(emptyRes.code).toBe(0)
    expect(emptyRes.json().detail.stats.pages).toBe(3)

    const hugeMd = join(dir, 'huge.md')
    writeFileSync(hugeMd, `# Big Heading\n\n${'Chunk me safely across slides. '.repeat(3500)}`, 'utf8')
    const hugeRes = await run(
      ['convert-pipeline', hugeMd, '--format', 'outline', '--max-slides', '8', '--dry-run', '--json'],
      { cwd: dir },
    )
    expect(hugeRes.code).toBe(0)
    expect(hugeRes.json().detail.stats.pages).toBeLessThanOrEqual(8)
    expect(hugeRes.json().detail.stats.chunksCreated).toBeGreaterThan(1)
    expect(readdirSync(dir).filter((f) => f.endsWith('.part'))).toEqual([])
  })
})
