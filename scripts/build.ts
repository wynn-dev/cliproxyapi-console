/**
 * Builds the console as one executable per platform: a Node single executable application (SEA).
 *
 *   node scripts/build.ts                      this machine's platform, into release/cliproxyui-<os>-<arch>
 *   node scripts/build.ts --all --release --version 0.1.0-edge.12
 *                                              every platform, gzipped, with SHA256SUMS and VERSION
 *
 * The server is bundled into one CommonJS file with Vite (already a dependency), and the built SPA
 * (dist/, from `vite build`) and a package.json carrying the version are embedded as SEA assets. That
 * blob is the same for every target, and postject injects it into the pinned Node of each one,
 * downloaded once into .cache/ (checked against nodejs.org's SHASUMS256), so every target builds on one
 * machine. macOS needs a signature to run on Apple silicon: an ad-hoc one, with codesign on a Mac and
 * rcodesign elsewhere.
 *
 * Node 24, not 26: the same major the tests run on, and Node 26's Linux builds need libatomic, which
 * minimal systems lack. Its SEA takes a CommonJS main only, so the server has no top-level await.
 */
import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { parseArgs, promisify } from 'node:util'
import zlib from 'node:zlib'

const run = promisify(execFile)

/** The Node every binary runs on. The blob is built by this same version, as SEA requires. */
const NODE = 'v24.24.0'
const POSTJECT = '1.0.0-alpha.6'
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'
export const TARGETS = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64'] as const
type Target = (typeof TARGETS)[number]

const RCODESIGN = {
  version: '0.29.0',
  sha256: {
    x64: 'dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002',
    arm64: '4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f',
  } as Record<string, string>,
}

const root = path.resolve(import.meta.dirname, '..')
const cache = path.join(root, '.cache')
const work = path.join(root, 'build')
const out = path.join(root, 'release')

const { values } = parseArgs({
  options: {
    all: { type: 'boolean' },
    target: { type: 'string', multiple: true },
    release: { type: 'boolean' },
    version: { type: 'string' },
  },
})

const host = `${process.platform}-${process.arch}` as Target
const targets: Target[] = values.all ? [...TARGETS] : ((values.target as Target[] | undefined) ?? [host])
for (const t of targets) if (!TARGETS.includes(t)) throw new Error(`Unknown target ${t}; one of ${TARGETS.join(', ')}`)
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { name: string; version: string }
const version = values.version ?? pkg.version

const time = async <T>(what: string, fn: () => Promise<T>) => {
  const start = performance.now()
  const result = await fn()
  console.log(`  ${what} (${((performance.now() - start) / 1000).toFixed(1)}s)`)
  return result
}

async function download(url: string) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

const sha256 = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex')

/** Runs a fetch once, however many targets ask for it at the same time. */
function once<A extends unknown[]>(fn: (...args: A) => Promise<string>) {
  const pending = new Map<string, Promise<string>>()
  return (...args: A) => {
    const key = JSON.stringify(args)
    if (!pending.has(key)) pending.set(key, fn(...args))
    return pending.get(key)!
  }
}

let nodeSums: Promise<string> | undefined

/** The pinned Node for a target, downloaded and verified once. */
const nodeFor = once(async (target: Target) => {
  const name = `node-${NODE}-${target}`
  const bin = path.join(cache, name, 'bin/node')
  if (fs.existsSync(bin)) return bin
  nodeSums ??= download(`https://nodejs.org/dist/${NODE}/SHASUMS256.txt`).then(String)
  const tarball = `${name}.tar.xz`
  const [data, sums] = await Promise.all([download(`https://nodejs.org/dist/${NODE}/${tarball}`), nodeSums])
  const expected = sums.split('\n').find((l) => l.endsWith(`  ${tarball}`))?.split(' ')[0]
  if (!expected || expected !== sha256(data)) throw new Error(`${tarball} does not match nodejs.org's SHASUMS256.txt`)
  fs.mkdirSync(cache, { recursive: true })
  const file = path.join(cache, tarball)
  fs.writeFileSync(file, data)
  await run('tar', ['-xJf', file, '-C', cache, `${name}/bin/node`])
  fs.rmSync(file)
  return bin
})

/** rcodesign, for signing macOS binaries on another system. */
const rcodesign = once(async () => {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const name = `apple-codesign-${RCODESIGN.version}-${arch}-unknown-linux-musl`
  const bin = path.join(cache, name, 'rcodesign')
  if (fs.existsSync(bin)) return bin
  const data = await download(`https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F${RCODESIGN.version}/${name}.tar.gz`)
  if (sha256(data) !== RCODESIGN.sha256[process.arch]) throw new Error(`${name}.tar.gz has an unexpected checksum`)
  fs.mkdirSync(cache, { recursive: true })
  const file = path.join(cache, `${name}.tar.gz`)
  fs.writeFileSync(file, data)
  await run('tar', ['-xzf', file, '-C', cache, `${name}/rcodesign`])
  fs.rmSync(file)
  return bin
})

/** postject, which injects the blob into a Node binary of any platform. */
async function postject() {
  const dir = path.join(cache, `postject-${POSTJECT}`)
  const cli = path.join(dir, 'node_modules/postject/dist/cli.js')
  if (!fs.existsSync(cli)) {
    await run('npm', ['install', '--prefix', dir, '--no-save', '--no-audit', '--no-fund', '--loglevel=error', `postject@${POSTJECT}`])
  }
  return cli
}

/** The server as one CommonJS file, with every dependency inlined. */
async function bundle() {
  const { build } = await import('vite')
  await build({
    configFile: false,
    publicDir: false,
    logLevel: 'warn',
    build: {
      ssr: path.join(root, 'server/cli.ts'),
      outDir: path.join(work, 'server'),
      emptyOutDir: true,
      target: 'node24',
      minify: true,
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'cliproxyui.cjs', codeSplitting: false } },
    },
    ssr: { noExternal: true, target: 'node' },
  })
  return path.join(work, 'server/cliproxyui.cjs')
}

/** The SEA assets: the SPA under dist/, and a package.json with the version `--version` and the UI show. */
function assets() {
  const dist = path.join(root, 'dist')
  if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('Build the SPA first: `pnpm vite build`.')
  const manifest = path.join(work, 'package.json')
  fs.writeFileSync(manifest, JSON.stringify({ name: pkg.name, version }))
  const files: Record<string, string> = { 'package.json': manifest }
  for (const rel of fs.readdirSync(dist, { recursive: true, encoding: 'utf8' })) {
    const file = path.join(dist, rel)
    if (fs.statSync(file).isFile()) files[`dist/${rel.split(path.sep).join('/')}`] = file
  }
  return files
}

/** The SEA blob: the bundle and its assets, for every target. */
async function blob(main: string, files: Record<string, string>, hostNode: string) {
  const output = path.join(work, 'sea.blob')
  const config = path.join(work, 'sea.json')
  fs.writeFileSync(
    config,
    JSON.stringify({
      main,
      output,
      assets: files,
      disableExperimentalSEAWarning: true,
      // Both are platform-specific, and every target is built here.
      useCodeCache: false,
      useSnapshot: false,
    }),
  )
  await run(hostNode, ['--experimental-sea-config', config])
  return output
}

async function buildTarget(target: Target, sea: string, inject: string) {
  const output = path.join(out, `cliproxyui-${target}`)
  fs.copyFileSync(await nodeFor(target), output)
  fs.chmodSync(output, 0o755)
  const mac = target.startsWith('darwin')
  // Node's own signature, which the injection breaks; the binary is signed again after.
  if (mac && process.platform === 'darwin') await run('codesign', ['--remove-signature', output])
  await run(process.execPath, [inject, output, 'NODE_SEA_BLOB', sea, '--sentinel-fuse', FUSE, ...(mac ? ['--macho-segment-name', 'NODE_SEA'] : [])])
  if (mac) {
    if (process.platform === 'darwin') await run('codesign', ['--sign', '-', '--force', output])
    else await run(await rcodesign(), ['sign', output])
  }
  if (!values.release) return
  const gz = `${output}.gz`
  await pipeline(fs.createReadStream(output), zlib.createGzip({ level: 6 }), fs.createWriteStream(gz))
  return `${sha256(fs.readFileSync(gz))}  ${path.basename(gz)}`
}

console.log(`Building cliproxyui ${version} for ${targets.join(', ')}`)
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out, { recursive: true })
const [main, hostNode, inject] = await Promise.all([
  time('bundled the server', bundle),
  time(`fetched Node ${NODE}`, () => Promise.all(targets.map(nodeFor)).then(() => nodeFor(host))),
  time('fetched postject', postject),
])
const sea = await time('built the SEA blob', () => blob(main, assets(), hostNode))
const sums = await time('built the executables', () => Promise.all(targets.map((t) => buildTarget(t, sea, inject))))
if (values.release) {
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), `${sums.join('\n')}\n`)
  fs.writeFileSync(path.join(out, 'VERSION'), `${version}\n`)
}
for (const f of fs.readdirSync(out)) console.log(`  release/${f}  ${(fs.statSync(path.join(out, f)).size / 1e6).toFixed(1)} MB`)
