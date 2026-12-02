import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = join(root, 'dist')
const revision = execFileSync('git', ['show', '-s', '--format=%H %ct', 'HEAD'], {
  cwd: root, encoding: 'utf8',
}).trim()
const [commit, seconds] = revision.split(' ')
const timestamp = new Date(Number(seconds) * 1000).toISOString().slice(0, 19).replace(/\D/g, '')

mkdirSync(dist, { recursive: true })
const staging = mkdtempSync(join(dist, '.pack-'))
try {
  // Both the version and the shipped files come from the same commit.
  const tree = join(staging, 'source')
  const archive = join(staging, 'source.tar')
  mkdirSync(tree)
  execFileSync('git', ['archive', '--format=tar', '-o', archive, commit], { cwd: root })
  execFileSync('tar', ['-xf', archive, '-C', tree])

  const manifestPath = join(tree, 'package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const [baseVersion] = manifest.version.split('-')
  manifest.version = `${baseVersion}-beta.${timestamp}.g${commit.slice(0, 12)}`
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')

  const packed = execFileSync(process.execPath, [
    process.env.npm_execpath, 'pack', '--json', '--ignore-scripts', '--pack-destination', staging,
  ], { cwd: tree, encoding: 'utf8' })
  const [{ filename }] = JSON.parse(packed)
  renameSync(join(staging, filename), join(dist, filename))
  console.log(join(dist, filename))
} finally {
  rmSync(staging, { recursive: true, force: true })
}
