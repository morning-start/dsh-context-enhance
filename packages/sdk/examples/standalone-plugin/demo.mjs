import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMyTool } from './index.js'

const root = mkdtempSync(join(tmpdir(), 'my-tool-'))
const tool = createMyTool()
try {
  const gate = tool.ensureReady(root, { id: 'demo-agent' })
  const state = await gate.settled
  console.log('setup state:', state)
  console.log('status:', tool.setupStatus(root))
} finally {
  await tool.dispose()
  rmSync(root, { recursive: true, force: true })
}
