import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFrontmatter } from '../src/host/frontmatter.js'

test('folded block scalar joins lines and keeps paragraph breaks', () => {
  const text = '---\nname: demo\ndescription: >-\n  one line\n  continues here\n\n  second paragraph\n---\n\n# Body\n\nText.\n'
  const parsed = parseFrontmatter(text)
  assert.equal(parsed.data.name, 'demo')
  assert.equal(parsed.data.description, 'one line continues here\nsecond paragraph')
  assert.equal(parsed.body, '# Body\n\nText.')
})

test('plain scalar can continue on indented lines', () => {
  const parsed = parseFrontmatter('---\nname: x\ndescription: first line\n  second line\nother: "quoted value"\n---\nbody\n')
  assert.equal(parsed.data.description, 'first line second line')
  assert.equal(parsed.data.other, 'quoted value')
  assert.equal(parsed.body, 'body')
})

test('literal block scalar keeps newlines', () => {
  const parsed = parseFrontmatter('---\nname: x\ndescription: |-\n  a\n  b\n---\nbody\n')
  assert.equal(parsed.data.description, 'a\nb')
})

test('text without front matter is all body', () => {
  const parsed = parseFrontmatter('# Just markdown\n')
  assert.deepEqual(parsed.data, {})
  assert.equal(parsed.body, '# Just markdown\n')
})

test('CRLF input is normalized', () => {
  const parsed = parseFrontmatter('---\r\nname: win\r\ndescription: >-\r\n  folded\r\n  value\r\n---\r\nbody\r\n')
  assert.equal(parsed.data.description, 'folded value')
  assert.equal(parsed.body, 'body')
})
