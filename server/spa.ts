import path from 'node:path'
import { getAssetKeys, getRawAsset } from 'node:sea'
import { serveStatic } from '@hono/node-server/serve-static'
import type { Hono } from 'hono'
import { getMimeType } from 'hono/utils/mime'
import { paths } from './env.ts'
import { inBinary } from './version.ts'

/** Serves the built SPA: from the binary's embedded assets, or from dist/ on disk. Paths that are no file get index.html. */
export function serveSpa(app: Hono) {
  if (!inBinary) {
    const root = path.relative(process.cwd(), paths.dist)
    app.use('/*', serveStatic({ root }))
    app.get('*', serveStatic({ root, path: 'index.html' }))
    return
  }
  const keys = new Set(getAssetKeys())
  const file = (name: string) => (keys.has(`dist/${name}`) ? name : undefined)
  app.get('*', (c) => {
    let name: string | undefined
    try {
      name = file(decodeURIComponent(c.req.path).replace(/^\/+/, ''))
    } catch {
      /* a malformed path is no file */
    }
    name ??= 'index.html'
    const body = new Uint8Array(getRawAsset(`dist/${name}`) as ArrayBuffer)
    return c.body(body, 200, { 'Content-Type': getMimeType(name) ?? 'application/octet-stream' })
  })
}
