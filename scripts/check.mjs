#!/usr/bin/env node
/**
 * Repository self-check. Runs in CI via `npm run check`.
 *
 * Checks:
 *  1. repository text files outside generated/local directories are valid UTF-8 without BOM
 *  2. every .js/.mjs/.cjs file passes `node --check`
 *  3. every relative Markdown link resolves to an existing file
 *  4. every .json file parses
 *  5. external producers can safely attach and refresh a block on an older card
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { extname, join, dirname, resolve, relative, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { createBoard } from '../src/host/board.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// Directories that are generated, local-only, or vendored third-party source.
// `.dev_content/` is the local-only development workspace (not committed yet).
const SKIP_DIRS = new Set(['.git', '.dev_content', 'node_modules', '.pnpm-store', 'coverage', 'dist', 'build', 'dsh-src'])

const SYNTAX_EXTS = new Set(['.js', '.mjs', '.cjs'])
const errors = []
let fileCount = 0
let mdLinkCount = 0

function toPosix(p) {
  return p.split(sep).join('/')
}

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) yield* walk(full)
    } else if (entry.isFile() && entry.name !== '.git') {
      yield full
    }
  }
}

function checkMarkdownLinks(file, text) {
  // Ignore fenced code blocks and inline code so example links do not fail the check.
  const body = text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/~~~[\s\S]*?~~~/g, '')
    .replace(/`[^`\n]*`/g, '')

  const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g
  for (const match of body.matchAll(linkRe)) {
    let target = match[1].trim().replace(/^<|>$/g, '')
    if (!target || target.startsWith('#')) continue
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue

    try {
      target = decodeURIComponent(target)
    } catch {
      // Keep the raw target; the existence check will report it if needed.
    }
    const clean = target.split('#')[0].split('?')[0]
    if (!clean) continue

    mdLinkCount++
    const resolved = resolve(dirname(file), clean)
    if (!existsSync(resolved)) {
      errors.push(`${toPosix(relative(root, file))}: broken relative link -> ${target}`)
    }
  }
}

for (const file of walk(root)) {
  const rel = toPosix(relative(root, file))
  const buf = readFileSync(file)

  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    errors.push(`${rel}: UTF-8 BOM found (must be UTF-8 without BOM)`)
  }

  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
  } catch {
    errors.push(`${rel}: not valid UTF-8`)
    continue
  }
  fileCount++

  const ext = extname(file).toLowerCase()

  if (SYNTAX_EXTS.has(ext)) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    if (result.status !== 0) {
      const detail = (result.stderr || result.stdout || '').trim().split(/\r?\n/).slice(0, 4).join(' | ')
      errors.push(`${rel}: node --check failed -> ${detail}`)
    }
  }

  if (ext === '.json') {
    try {
      JSON.parse(text)
    } catch (error) {
      errors.push(`${rel}: invalid JSON -> ${error.message}`)
    }
  }

  if (ext === '.md') {
    checkMarkdownLinks(file, text)
  }
}

console.log(`checked ${fileCount} files, ${mdLinkCount} relative Markdown links`)

if (errors.length > 0) {
  console.error(`\n${errors.length} problem(s):`)
  for (const error of errors) console.error(`  - ${error}`)
  process.exit(1)
}

console.log('OK: UTF-8/no-BOM, syntax, JSON and Markdown links are clean')

// Keep this producer contract runnable from a fresh checkout, without a DSH profile.
async function checkProducerContract() {
  const tables = new Map()
  const board = createBoard({}, { table(name) {
    if (!tables.has(name)) tables.set(name, new Map())
    const rows = tables.get(name)
    return {
      get: id => rows.get(id),
      put: (id, value) => rows.set(id, value),
      update(id, transform) {
        const value = transform(rows.get(id))
        rows.set(id, value)
        return value
      },
    }
  } })
  const { id, rev } = await board.createCard({ title: 'Legacy card', body: 'Old text', kind: 'reference' }, 'human')
  const block = { id: 'sample', type: 'example.reading', version: 2, data: { value: 7 } }
  const first = await board.insertBlock({ id, block, ifRev: rev })
  assert.equal(first.card.body, 'Old text')
  assert.equal(first.inserted, true)
  const replay = await board.insertBlock({ id, block, ifRev: rev })
  assert.equal(replay.inserted, false)
  assert.equal(replay.card.rev, first.card.rev)
  const changed = { ...block, data: { value: 8 } }
  await assert.rejects(() => board.replaceBlock({ id, block: changed, ifRev: rev }), { code: 'stale_revision' })
  const replacement = await board.replaceBlock({ id, block: changed, ifRev: first.card.rev })
  assert.deepEqual(replacement.card.blocks, [changed])
}
await checkProducerContract()
console.log('OK: external block insertion, replay and revision-checked replacement')
