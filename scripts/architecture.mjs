import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const entries = [manifest.exports['.'].replace(/^\.\//, ''), 'src/client/entry.js']
const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: entries,
  bundle: true,
  packages: 'external',
  platform: 'neutral',
  loader: { '.css': 'text' },
  outdir: 'dist',
  write: false,
  metafile: true,
})

const modules = Object.keys(metafile.inputs).sort().map(path => {
  const imports = metafile.inputs[path].imports
  const targets = external => [...new Set(imports.filter(edge => Boolean(edge.external) === external)
    .map(edge => edge.path))].sort()
  return { path, layer: path.split('/')[1], dependencies: targets(false), external: targets(true) }
})
const byPath = new Map(modules.map(module => [module.path, module]))

// Two modules belong to the same cyclic component if each can reach the other.
function reachableFrom(module) {
  const pending = [...module.dependencies]
  const visited = new Set()
  while (pending.length) {
    const path = pending.pop()
    if (visited.has(path)) continue
    visited.add(path)
    pending.push(...byPath.get(path).dependencies)
  }
  return visited
}
const reach = new Map(modules.map(module => [module.path, reachableFrom(module)]))
const cycles = []
const grouped = new Set()
for (const [path, reachable] of reach) {
  if (grouped.has(path) || !reachable.has(path)) continue
  const group = [...reachable].filter(other => reach.get(other).has(path)).sort()
  for (const member of group) grouped.add(member)
  cycles.push(group)
}
const graph = { entries, modules, cycles }
const template = await readFile(new URL('./architecture.html', import.meta.url), 'utf8')
const output = join(root, 'dist', 'architecture')
await mkdir(output, { recursive: true })
const html = template.replace('<!-- GRAPH_DATA -->', () => JSON.stringify(graph).replace(/</g, '\\u003c'))
await writeFile(join(output, 'index.html'), html)
const edges = modules.reduce((total, module) => total + module.dependencies.length, 0)
console.log(`${modules.length} modules, ${edges} internal edges, ${cycles.length} cyclic groups\n${join(output, 'index.html')}`)
