import fs from 'node:fs'
import path from 'node:path'
import { getAsset, isSea } from 'node:sea'

/** The binary embeds its package.json and SPA as assets (see scripts/build.ts). */
export const inBinary = isSea()

/** The repo root, or the npm package's, holding package.json and the built SPA (dist/). None in the binary. */
export const root = inBinary ? '' : path.resolve(import.meta.dirname, '..')

const manifest = inBinary ? getAsset('package.json', 'utf8') : fs.readFileSync(path.join(root, 'package.json'), 'utf8')

/** This console's version: 0.1.0-edge.N in a release, the bare package version in a source checkout. */
export const VERSION = (JSON.parse(manifest) as { version: string }).version
