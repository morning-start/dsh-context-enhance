import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalog } from '../src/catalog.js'
import { buildSkillRegistration } from '../src/skills.js'
import { buildMcpEntry } from '../src/scopes/shared.js'

const root = fileURLToPath(new URL('../../..', import.meta.url))

test('shipped catalog loads the built-in providers and their skills', () => {
  const { providers, problems } = loadCatalog(root)
  assert.deepEqual(problems, [])
  const codegraph = providers.find(provider => provider.id === 'codegraph')
  const sidegraph = providers.find(provider => provider.id === 'sidegraph')
  const serena = providers.find(provider => provider.id === 'serena')
  const deepwiki = providers.find(provider => provider.id === 'deepwiki')
  const context7 = providers.find(provider => provider.id === 'context7')
  const semgrep = providers.find(provider => provider.id === 'semgrep')
  const contextEngineering = providers.find(provider => provider.id === 'context-engineering')
  assert.ok(codegraph)
  assert.ok(sidegraph)
  assert.ok(serena)
  assert.ok(deepwiki)
  assert.ok(context7)
  assert.ok(semgrep)
  assert.ok(contextEngineering)
  assert.equal(codegraph.serverName, 'codegraph')
  assert.deepEqual(codegraph.skills.map(skill => skill.name), ['codegraph-explore'])
  assert.equal(sidegraph.skills.length, 14)
  assert.ok(sidegraph.skills.some(skill => skill.name === 'sidegraph-explain-why'))
  assert.equal(codegraph.scope, 'global')
  assert.equal(sidegraph.scope, 'project')
  assert.equal(sidegraph.projectRoot, 'git')
  assert.equal(sidegraph.mcp.command, 'uvx')
  assert.ok(sidegraph.mcp.args.includes('sidegraph==0.41.0'))

  assert.equal(serena.serverName, 'serena')
  assert.equal(serena.scope, 'project')
  assert.equal(serena.projectRoot, 'markers')
  assert.deepEqual(serena.rootMarkers, ['.serena/project.yml', '.git'])
  assert.deepEqual(serena.skills.map(skill => skill.name), ['serena'])
  assert.equal(serena.mcp.command, 'uvx')
  assert.ok(serena.mcp.args.includes('serena-agent==2.1.0'))
  assert.ok(serena.mcp.args.includes('--project-from-cwd'))
  assert.ok(serena.mcp.args.includes('--agent-interface'))
  assert.ok(serena.mcp.args.includes('tools'))

  const contextMode = providers.find(provider => provider.id === 'context-mode')
  assert.ok(contextMode)
  assert.equal(contextMode.scope, 'session')
  assert.equal(contextMode.category, 'saving')
  assert.deepEqual(contextMode.risks, ['host-exec'])
  assert.equal(contextMode.toolPipeline, 'context-mode')
  assert.deepEqual(contextMode.tools.deny, ['ctx_upgrade', 'ctx_doctor'])
  assert.equal(contextMode.mcp.command, 'npx')
  assert.ok(contextMode.mcp.args.includes('context-mode@2.2.24'))
  assert.ok(contextMode.mcp.args.includes('claude-code'), 'the hook protocol and the MCP server share the claude-code adapter')
  assert.deepEqual(contextMode.skills.map(skill => skill.name), ['context-mode-usage'])

  assert.equal(deepwiki.scope, 'global')
  assert.equal(deepwiki.category, 'augment')
  assert.equal(deepwiki.serverName, 'deepwiki')
  assert.equal(deepwiki.mcp.transport, 'streamable-http')
  assert.equal(deepwiki.mcp.url, 'https://mcp.deepwiki.com/mcp')
  assert.equal(deepwiki.mcp.command, undefined)
  assert.deepEqual(deepwiki.skills.map(skill => skill.name), ['deepwiki-usage'])

  assert.equal(context7.scope, 'global')
  assert.equal(context7.category, 'augment')
  assert.equal(context7.serverName, 'context7')
  assert.equal(context7.mcp.transport, 'streamable-http')
  assert.equal(context7.mcp.url, 'https://mcp.context7.com/mcp')
  assert.equal(context7.mcp.command, undefined)
  assert.deepEqual(context7.skills.map(skill => skill.name), ['context7-usage'])

  assert.equal(semgrep.scope, 'project')
  assert.equal(semgrep.projectRoot, 'git')
  assert.equal(semgrep.category, 'guard')
  assert.deepEqual(semgrep.risks, ['host-exec'])
  assert.equal(semgrep.mcp.transport, 'stdio')
  assert.equal(semgrep.mcp.command, 'uvx')
  assert.ok(semgrep.mcp.args.includes('semgrep==1.190.0'))
  assert.deepEqual(semgrep.mcp.args.slice(-2), ['semgrep', 'mcp'])
  assert.equal(semgrep.mcp.toolLoading, 'on-demand')
  assert.deepEqual(semgrep.skills.map(skill => skill.name), ['semgrep-scan'])

  assert.equal(contextEngineering.scope, 'skills')
  assert.equal(contextEngineering.category, 'augment')
  assert.equal(contextEngineering.mcp, undefined)
  assert.equal(contextEngineering.serverName, 'context-engineering')
  assert.deepEqual(contextEngineering.skills.map(skill => skill.name), ['context-engineering'])
})

test('hyphenated MCP tool placeholders and hosted credential templates are preserved', () => {
  const { providers } = loadCatalog(root)
  const context7 = providers.find(provider => provider.id === 'context7')
  const built = buildSkillRegistration(context7, context7.skills[0], 'ctx-test')
  assert.match(built.content, /mcp__ctx-test__resolve-library-id/)
  assert.match(built.content, /mcp__ctx-test__query-docs/)
  assert.doesNotMatch(built.content, /\{\{tool:/)

  const entry = buildMcpEntry({
    mcp: {
      transport: 'streamable-http',
      url: 'https://example.test/mcp',
      headers: { Authorization: 'Bearer ${credential:EXAMPLE_TOKEN}' },
      expandTemplates: true,
    },
  })
  assert.deepEqual(entry, {
    transport: 'streamable-http',
    url: 'https://example.test/mcp',
    headers: { Authorization: 'Bearer ${credential:EXAMPLE_TOKEN}' },
    expandTemplates: true,
  })
})

test('tool placeholders and the sidegraph runtime note are resolved against the actual server name', () => {
  const { providers } = loadCatalog(root)
  const codegraph = providers.find(provider => provider.id === 'codegraph')
  const built = buildSkillRegistration(codegraph, codegraph.skills[0], 'other-name')
  assert.match(built.content, /mcp__other-name__codegraph_explore/)
  assert.doesNotMatch(built.content, /\{\{tool:/)
  assert.equal(built.provider, 'context-enhance')
  assert.equal(built.source, 'bundled')

  const sidegraph = providers.find(provider => provider.id === 'sidegraph')
  const skill = sidegraph.skills.find(candidate => candidate.name === 'sidegraph-explain-why')
  const adapted = buildSkillRegistration(sidegraph, skill, 'sg-test')
  assert.match(adapted.content, /mcp__sg-test__get_task_context/)
  assert.match(adapted.content, /sidegraph-<name>/)
  assert.ok(adapted.content.endsWith(skill.content.trimEnd()))

  const serena = providers.find(provider => provider.id === 'serena')
  const serenaSkill = buildSkillRegistration(serena, serena.skills[0], 'serena-fallback')
  assert.match(serenaSkill.content, /mcp__serena-fallback__initial_instructions/)
  assert.match(serenaSkill.content, /mcp__serena-fallback__<tool>/)
  assert.match(serenaSkill.content, /mcp__serena-fallback__get_symbols_overview/)
  assert.doesNotMatch(serenaSkill.content, /\{\{server\}\}/)
})

test('a broken provider is reported and skipped without dropping the good one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'context-enhance-catalog-'))
  try {
    mkdirSync(join(dir, 'providers', 'good', 'skills', 'explore'), { recursive: true })
    writeFileSync(join(dir, 'providers', 'good', 'provider.json'), JSON.stringify({
      id: 'good', name: 'Good', description: 'A good provider', mcp: { transport: 'stdio', command: 'good-mcp' },
      skills: { dir: 'skills', namePrefix: 'good-' },
    }))
    writeFileSync(join(dir, 'providers', 'good', 'skills', 'explore', 'SKILL.md'), '---\nname: explore\ndescription: Explore well.\n---\nUse a tool.\n')

    mkdirSync(join(dir, 'providers', 'bad'), { recursive: true })
    writeFileSync(join(dir, 'providers', 'bad', 'provider.json'), '{ not json')

    mkdirSync(join(dir, 'providers', 'wrong-id'), { recursive: true })
    writeFileSync(join(dir, 'providers', 'wrong-id', 'provider.json'), JSON.stringify({
      id: 'another', name: 'X', description: 'X', mcp: { transport: 'stdio', command: 'x' },
    }))

    const { providers, problems } = loadCatalog(dir)
    assert.deepEqual(providers.map(provider => provider.id), ['good'])
    assert.equal(providers[0].skills[0].name, 'good-explore')
    assert.equal(problems.length, 2)
    assert.ok(problems.some(problem => problem.id === 'bad' && /JSON/.test(problem.message)))
    assert.ok(problems.some(problem => problem.id === 'wrong-id' && /id/.test(problem.message)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
