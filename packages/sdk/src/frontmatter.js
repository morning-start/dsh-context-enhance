/**
 * Minimal YAML front-matter reader for SKILL.md files.
 *
 * Provider skills use only scalar keys, plain single-line scalars, and the
 * folded / literal block scalars (`>`, `>-`, `|`, `|-`). A full YAML parser is
 * deliberately avoided so the plugin ships no runtime dependency.
 */

function unquote(value) {
  const text = value.trim()
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if (first === "'" && last === "'") return text.slice(1, -1).replace(/''/g, "'")
    if (first === '"' && last === '"') {
      try { return JSON.parse(text) } catch { return text.slice(1, -1) }
    }
  }
  return text
}

function foldLines(lines) {
  const paragraphs = []
  let current = []
  for (const line of lines) {
    if (line.trim() === '') {
      if (current.length > 0) {
        paragraphs.push(current.join(' '))
        current = []
      }
    } else {
      current.push(line.trim())
    }
  }
  if (current.length > 0) paragraphs.push(current.join(' '))
  return paragraphs.join('\n')
}

/**
 * @param {string} text Raw SKILL.md content.
 * @returns {{ data: Record<string, string>, body: string }} Parsed front matter
 *   values and the markdown body that follows the closing delimiter.
 */
export function parseFrontmatter(text) {
  const source = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = source.split('\n')
  if (lines[0]?.trim() !== '---') return { data: {}, body: source }

  let end = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') { end = i; break }
  }
  if (end < 0) return { data: {}, body: source }

  const fm = lines.slice(1, end)
  const data = {}
  let i = 0
  while (i < fm.length) {
    const line = fm[i]
    const match = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/)
    if (!match) { i++; continue }
    const key = match[1]
    const raw = match[2].trim()

    if (/^[>|][+-]?$/.test(raw)) {
      const folded = raw[0] === '>'
      const collected = []
      let j = i + 1
      while (j < fm.length) {
        const next = fm[j]
        if (next.trim() === '' || /^\s/.test(next)) { collected.push(next); j++; continue }
        break
      }
      i = j
      while (collected.length > 0 && collected[collected.length - 1].trim() === '') collected.pop()
      const nonblank = collected.filter(item => item.trim() !== '')
      const indent = nonblank.length > 0
        ? Math.min(...nonblank.map(item => item.match(/^\s*/)[0].length))
        : 0
      const dedented = collected.map(item => item.slice(indent))
      data[key] = folded ? foldLines(dedented) : dedented.join('\n').replace(/\s+$/, '')
      continue
    }

    // Plain scalar, possibly continued on more-indented lines.
    const parts = [raw]
    let j = i + 1
    while (j < fm.length && /^\s+\S/.test(fm[j])) {
      parts.push(fm[j].trim())
      j++
    }
    i = j
    data[key] = unquote(parts.join(' ').trim())
  }

  const body = lines.slice(end + 1).join('\n').replace(/^\n+/, '').trimEnd()
  return { data, body }
}
