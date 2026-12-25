#!/usr/bin/env node
/**
 * Standalone static checks for this plugin (no DSH host required).
 * Run: node scripts/check.mjs
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadCatalog, buildSkillRegistration } from '@morning-start/dsh-context-enhance-sdk'

const root = fileURLToPath(new URL('..', import.meta.url))
const errors = []
const fail = message => errors.push(message)

const catalog = loadCatalog(root)
for (const problem of catalog.problems) fail(`provider ${problem.id}: ${problem.message}`)
if (catalog.providers.length === 0) fail('catalog has no providers')

// Every skill must build without placeholder leftovers, also under a fallback server name.
for (const provider of catalog.providers) {
  for (const skill of provider.skills) {
    try {
      const built = buildSkillRegistration(provider, skill, 'fallback-name')
      if (/\{\{tool:[^}]+\}\}|\{\{server\}\}/.test(built.content)) fail(`skill ${skill.name} has an unresolved {{tool:…}} or {{server}} placeholder`)
      if (built.content.trim() === '') fail(`skill ${skill.name} has empty content`)
    } catch (error) {
      fail(`skill ${skill.name} failed to build: ${error.message}`)
    }
  }
}

// package.json basics
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
if (pkg.dsh?.bundle?.patch !== './cordis.patch.yml') fail('package.json dsh.bundle.patch must be ./cordis.patch.yml')
if (pkg.dsh?.client?.platform !== 'web') fail('package.json dsh.client.platform must be web')
for (const key of ['index.js', 'client.js', 'icon.svg', 'README.md', 'LICENSE', 'cordis.patch.yml']) {
  if (!existsSync(join(root, key))) fail(`missing ${key}`)
}
for (const key of ['exports', 'files']) {
  if (!pkg[key]) fail(`package.json has no ${key}`)
}
if (pkg.exports?.['.'] !== './index.js') fail('exports["."] must be ./index.js')
if (pkg.exports?.['./client'] !== './client.js') fail('exports["./client"] must be ./client.js')
if (pkg.exports?.['./icon'] !== './icon.svg') fail('exports["./icon"] must be ./icon.svg')

// Files in the package `files` list: every file in the tree must be covered or explicitly excluded.
const filesList = pkg.files ?? []
const patternToRegExp = pattern => {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\u0000').replace(/\*/g, '[^/]+').replace(/\u0000/g, '.*')
  return new RegExp(`^${escaped}$`)
}
const covered = rel => {
  const posix = rel.split(sep).join('/')
  for (const pattern of filesList) {
    const normalized = pattern.replace(/^\.\//, '').replace(/\/$/, '')
    if (posix === normalized) return true
    if (posix.startsWith(normalized + '/')) return true
    if (patternToRegExp(normalized).test(posix)) return true
  }
  return false
}
const skipTop = new Set([
  '.git', 'node_modules', 'tmp', 'package.json', '.gitignore', '.gitattributes', 'checks.json', 'market.json',
  '.dsh-sandbox.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'packages',
  '.serena', '.codegraph', '.sidegraph', 'graphify-out', '.ignore',
])
const skipPrefix = ['.github/']
const walk = dir => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    const rel = relative(root, full).split(sep).join('/')
    if (dir === root && skipTop.has(entry.name)) continue
    if (skipPrefix.some(prefix => rel.startsWith(prefix))) continue
    if (entry.isDirectory()) { walk(full); continue }
    if (!covered(rel)) fail(`file not covered by package.json "files": ${rel}`)
  }
}
walk(root)

// locale parity + required meta
const readLocale = lang => JSON.parse(readFileSync(join(root, 'locale', `${lang}.json`), 'utf8'))
const en = readLocale('en')
const zh = readLocale('zh')
const keys = value => value !== null && typeof value === 'object' ? Object.keys(value).sort().join(',') : ''
if (keys(en) !== keys(zh)) fail('locale/en.json and locale/zh.json have different top-level keys')
if (keys(en.meta) !== keys(zh.meta)) fail('locale meta keys differ between en and zh')
for (const lang of ['en', 'zh']) {
  const meta = readLocale(lang).meta ?? {}
  for (const field of ['title', 'description']) {
    if (typeof meta[field] !== 'string' || meta[field].trim() === '') fail(`locale/${lang}.json meta.${field} is missing`)
    if (/placeholder|占位/i.test(String(meta[field]))) fail(`locale/${lang}.json meta.${field} still looks like a placeholder`)
  }
}

// cordis patch row id / name
const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')
if (!patch.includes('id: dsh-context-enhance')) fail('cordis.patch.yml does not declare id: dsh-context-enhance')
if (!patch.includes(pkg.name)) fail('cordis.patch.yml does not reference the package name')

// Market metadata mirrors the package description in both languages.
const market = JSON.parse(readFileSync(join(root, 'market.json'), 'utf8'))
if (market.description?.en !== pkg.description) fail('market.json description.en should mirror package.json description')
if (market.description?.en !== en.meta?.description) fail('market.json description.en should mirror locale/en.json meta.description')
if (market.description?.zh !== zh.meta?.description) fail('market.json description.zh should mirror locale/zh.json meta.description')

// No placeholder artwork.
const icon = readFileSync(join(root, 'icon.svg'), 'utf8')
if (/aria-label="Placeholder icon"/i.test(icon)) fail('icon.svg is still the template placeholder')

if (errors.length > 0) {
  console.error(`FAIL (${errors.length})`)
  for (const error of errors) console.error(' - ' + error)
  process.exitCode = 1
} else {
  const skillCount = catalog.providers.reduce((sum, provider) => sum + provider.skills.length, 0)
  console.log(`OK: ${catalog.providers.length} providers, ${skillCount} skills; package files, locale, patch and metadata are consistent.`)
}
