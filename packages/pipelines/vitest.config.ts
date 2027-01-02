import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = dirname(fileURLToPath(import.meta.url))

export default defineConfig({
  resolve: {
    alias: {
      '@genoffice/pptx-engine/table-grid': resolve(here, '../pptx-engine/src/table-grid.ts'),
      '@genoffice/pptx-engine/identity': resolve(here, '../pptx-engine/src/identity.ts'),
      '@genoffice/pptx-engine/background-promote': resolve(
        here,
        '../pptx-engine/src/background-promote.ts',
      ),
      '@genoffice/pptx-engine/custgeom': resolve(here, '../pptx-engine/src/custgeom.ts'),
      '@genoffice/pptx-engine/chart-workbook': resolve(
        here,
        '../pptx-engine/src/chart-workbook.ts',
      ),
      '@genoffice/pptx-engine/dgm-hier': resolve(here, '../pptx-engine/src/dgm-hier.ts'),
      '@genoffice/pptx-engine': resolve(here, '../pptx-engine/src/index.ts'),
      '@genoffice/agent-core/redact-range': resolve(here, '../agent-core/src/redact-range.ts'),
      '@genoffice/font-metrics': resolve(here, '../font-metrics/src/index.ts'),
      '@genoffice/pptx-render/preset-geometry': resolve(
        here,
        '../pptx-render/src/preset-geometry.ts',
      ),
      '@genoffice/pptx-render': resolve(here, '../pptx-render/src/index.ts'),
      '@genoffice/docx-engine': resolve(here, '../docx-engine/src/index.ts'),
      '@genoffice/pdf2docx': resolve(here, '../pdf2docx/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
