// @mediabase/gateway — neutral HTTP/WS gateway (route-B extraction from
// @mediabase/server). Capability-agnostic: static SPA serving (frontend-static
// semantics), a WS JSON-RPC control plane over your method map, raw byte routes
// (data plane, pull) and byte STREAMS (data plane, push). Apps bring their own
// method map / routes / channels; nothing here knows any business service.
//
// Two shapes of data plane, because they answer different problems:
//   GET /api/<name>   pull  — one-shot/latest bytes, cacheable, trivially scalable
//   WS  /stream       push  — real-time frames with no per-frame HTTP overhead
// A producer publishes through the SAME sink interface for either; the gateway
// decides delivery and applies backpressure (dropping frames is better than
// building an unbounded queue in front of a live viewer).

import http from 'node:http'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { gzipSync } from 'node:zlib'
import { WebSocketServer } from 'ws'
import { makeServer, RpcCode, type RpcMethods } from '@mediabase/rpc'

/**
 * An inclusive byte window, as it appears in `Range: bytes=start-end` (RFC 9110
 * §14.1.1). `end` is INCLUSIVE and may run past the end of the resource — a
 * producer clamps it to what the resource actually holds.
 */
export interface RawRange {
  start: number
  end: number
}

export interface RawRoute {
  body: Uint8Array | null
  headers?: Record<string, string>
  /**
   * Length of the FULL resource in bytes, when `body` may be only part of it.
   *
   * Declaring it is how a route opts into byte-range serving: the gateway then
   * advertises `Accept-Ranges: bytes` and answers a satisfiable `Range` request
   * with `206` + `Content-Range`. Leave it out for one-shot or volatile
   * payloads (a live frame, a snapshot that changes between requests) — those
   * stay on the plain `200` path, because "bytes 100..200 of the latest frame"
   * is not a meaningful question.
   *
   * Contract when it IS declared: with no `Range` header the producer returns
   * the whole resource; with one it returns the requested window (or fewer
   * bytes, if it prefers to serve in chunks — the window in the response is
   * derived from the bytes handed back, never from the request).
   */
  totalSize?: number
}

/**
 * A raw route producer. It MAY accept the byte window the client asked for;
 * ignoring it (the shape every route used before ranges existed) is still
 * valid and simply means "always the whole thing".
 */
export type RawRouteFn = (range?: RawRange) => RawRoute

/**
 * A transport sink bound to one subscriber. `send` returns false when the frame
 * was dropped (slow client) — the producer learns that real-time data is being
 * shed instead of silently queueing it.
 */
export interface StreamSink {
  send(meta: Record<string, unknown>, body: Uint8Array): boolean
  subscribers(): number
  dropped(): number
}

/** What a capability registers so clients can subscribe to its channel. */
export interface StreamChannel {
  name: string
  attach(sink: StreamSink): () => void
}

export interface GatewayOptions {
  host?: string
  port?: number
  /** Absolute path to index.html inside the built web client. */
  distIndex: string
  /**
   * JSON-RPC method map (control plane). Pass a FUNCTION when the registry can
   * change while the gateway runs (a capability mounted at runtime): the map is
   * then resolved per request instead of frozen at construction.
   */
  methods: RpcMethods | (() => RpcMethods)
  /**
   * Raw byte routes served at /api/<name> (data plane); same lazy rule.
   * A producer receives the requested byte window (see `RawRoute.totalSize`)
   * and may answer with a slice.
   */
  rawRoutes?: Record<string, RawRouteFn> | (() => Record<string, RawRouteFn>)
  /**
   * Request/response POST endpoints at fixed paths (e.g. `/mcp`); same lazy rule.
   * The request body is capped at `maxPayload` bytes (413 beyond it), and the
   * paths are token-gated like `/api/*`.
   */
  postEndpoints?: Record<string, EndpointFn> | (() => Record<string, EndpointFn>)
  /**
   * General HTTP routes (exact or prefix, any HTTP method) for plugin bridges.
   */
  httpRoutes?: GatewayHttpRoute[] | (() => GatewayHttpRoute[])
  /**
   * Optional shared-secret gate. When set, the data plane (`/api/*`), the WS
   * endpoints and `/api/health` require `?token=` (or `Authorization: Bearer`).
   * The static SPA shell stays public — it holds no data. This is a local
   * trust boundary (another process on the machine), NOT a substitute for TLS or
   * multi-user auth.
   */
  auth?: { token: string }
  /** Bytes buffered in a socket above this are shed instead of queued (default 8 MiB). */
  streamHighWaterMark?: number
  /** Stream channels clients may subscribe to; same lazy rule as methods. */
  streams?: Record<string, StreamChannel> | (() => Record<string, StreamChannel>)
  /** Extra payload merged under GET /api/health's {ok:true,...}. */
  health?: () => unknown
  /**
   * Serve `Cross-Origin-Opener-Policy: same-origin` +
   * `Cross-Origin-Embedder-Policy: require-corp`, which is what makes
   * `SharedArrayBuffer` available to the page (a prerequisite for the
   * `@mediabase/shm` frame ring in a browser).
   *
   * Off by default on purpose: a cross-origin-isolated document refuses to load
   * cross-origin subresources that do not opt in with CORP/CORS, so a deployment
   * that embeds anything external would break. Turn it on when the client uses the
   * ring (CROSS_ORIGIN_ISOLATION=1 under the boot prefix) and keep the app self-hosted, or serve
   * the extra headers from the fronting proxy instead.
   */
  crossOriginIsolation?: boolean
  /**
   * Largest INCOMING WS frame accepted, in bytes (default 1 MiB). The control
   * plane carries commands and status, never media: a client that sends more is
   * a bug or an attack, and ws closes the socket (1009) instead of buffering it.
   * Server->client payloads are not affected (a capability may answer with more).
   */
  maxPayload?: number
  /** Concurrent WS connections across /rpc and /stream (default 64); beyond it an upgrade is refused with 503. */
  maxConnections?: number
  /** How long close() waits for in-flight HTTP responses and WS farewells (default 2000 ms). */
  drainTimeoutMs?: number
  /**
   * Called when a request handler throws — the gateway answers 500 and keeps
   * serving. Without this hook the failure would be silent (the gateway names no
   * logger by design: the host passes `ctx.log`).
   */
  onError?: (error: unknown, where: string) => void
}

export interface Gateway {
  /** Actual bound port (config.port may have been 0). */
  port(): number
  /** Live stream subscribers (per channel) — for health/introspection. */
  streamSubscribers(): Record<string, number>
  /** Resolves once the server is listening (or rejects on error). */
  ready(): Promise<void>
  /** Push a JSON-RPC notification to every connected client. */
  broadcast(method: string, params: unknown): void
  /**
   * Stop accepting, say goodbye to live sockets, let in-flight responses finish,
   * then resolve. Bounded by `drainTimeoutMs` (or `drainMs` here) — a stuck
   * socket delays shutdown, it never blocks it forever.
   */
  close(options?: { drainMs?: number }): Promise<void>
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
}

/** Text representations worth shrinking on the wire (never the byte routes). */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.map'])
/** A bundler content hash in the file name (`index-CJXz2xkP.js`) — safe to cache forever. */
const HASHED_ASSET = /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/

/** Caching + on-the-wire encoding for one static file, per modern-web guidance:
  * a hashed asset is immutable (re-download only when its name changes), the
  * SPA entry revalidates (it names the hashed assets), and text bodies are
  * gzipped when the client asks. Byte routes and streams are untouched. */
function staticPlan(target: string, body: Buffer, acceptEncoding: string | undefined): { headers: Record<string, string>; gzip: boolean } {
  const headers: Record<string, string> = {
    'content-type': MIME[extname(target)] ?? 'application/octet-stream',
    'cache-control': HASHED_ASSET.test(basename(target))
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
  }
  if (
    COMPRESSIBLE.has(extname(target)) && body.length > 1024 &&
    (acceptEncoding ?? '').includes('gzip')
  ) {
    headers['content-encoding'] = 'gzip'
    headers.vary = 'accept-encoding'
    return { headers, gzip: true }
  }
  return { headers, gzip: false }
}

async function serveStatic(pathname: string, res: http.ServerResponse, distRoot: string, distIndex: string, acceptEncoding?: string): Promise<void> {
  const target = resolve(normalize(join(distRoot, pathname)))
  if (target !== distRoot && !target.startsWith(distRoot + sep)) {
    res.writeHead(403)
    res.end()
    return
  }
  const serveIndex = async (): Promise<void> => {
    try {
      const body = await readFile(distIndex)
      const { headers, gzip } = staticPlan(distIndex, body, acceptEncoding)
      res.writeHead(200, headers)
      res.end(gzip ? gzipSync(body) : body)
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('web client not built.')
    }
  }
  if (target === distRoot || target === distIndex) {
    await serveIndex()
    return
  }
  try {
    const body = await readFile(target)
    const { headers, gzip } = staticPlan(target, body, acceptEncoding)
    res.writeHead(200, headers)
    res.end(gzip ? gzipSync(body) : body)
  } catch {
    await serveIndex()
  }
}

/**
 * Parse a single `Range: bytes=start-end` header into an inclusive window.
 *
 * Returns null for every shape this gateway will not slice — no header, a unit
 * other than `bytes`, a multi-range list, `bytes=-500` (a suffix range needs the
 * total length up front, and only the producer knows that), or a spec that is
 * unsatisfiable on its face. A null result means "answer the whole
 * representation", which RFC 9110 §14.2 explicitly allows: ranges are a
 * MAY, so an unparseable one degrades instead of failing the request.
 */
function parseRange(header: string | undefined): RawRange | null {
  if (header === undefined) return null
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null
  const first = m[1]!
  const last = m[2]!
  // `bytes=-` and `bytes=-500`: nothing (or only a suffix) was named.
  if (first === '') return null
  const start = Number(first)
  // An open-ended tail (`bytes=500-`) runs to EOF; the producer clamps it.
  const end = last === '' ? Number.MAX_SAFE_INTEGER : Number(last)
  if (start > end) return null
  return { start, end }
}

/** Constant-time comparison so a token cannot be guessed byte by byte. */
function tokenMatches(expected: string, provided: string | null): boolean {
  if (provided === null) return false
  const a = Buffer.from(expected)
  const b = Buffer.from(provided)
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

/** `?token=` first, then `Authorization: Bearer` (WS clients cannot set headers). */
function presentedToken(url: URL, req: http.IncomingMessage): string | null {
  const fromQuery = url.searchParams.get('token')
  if (fromQuery !== null && fromQuery !== '') return fromQuery
  const header = req.headers.authorization
  if (typeof header === 'string' && header.toLowerCase().startsWith('bearer ')) return header.slice(7).trim()
  return null
}

/** What a POST endpoint receives: the (bounded) request body. */
export interface EndpointRequest {
  body: Uint8Array
  /** The request's content-type header, as sent. */
  contentType: string
}

/** What a POST endpoint answers: status line, headers and body of its choice. */
export interface EndpointResponse {
  /** Default 200. */
  status?: number
  headers?: Record<string, string>
  /** String bodies are served as utf-8. */
  body: Uint8Array | string
}

/**
 * A request/response POST endpoint mounted at a fixed path — the shape a second
 * protocol dialect needs (Model Context Protocol, a webhook receiver). Unlike
 * byte routes these read the request body and choose their own status; a path
 * registered here takes POST precedence over a same-named raw route, and is
 * token-gated exactly like `/api/*` when `auth` is set.
 */
export type EndpointFn = (req: EndpointRequest) => EndpointResponse | Promise<EndpointResponse>

export interface GatewayHttpRequest {
  method: string
  path: string
  query: URLSearchParams
  headers: Record<string, string | string[] | undefined>
  body: Uint8Array
}

export interface GatewayHttpResponse {
  status?: number
  headers?: Record<string, string>
  body: Uint8Array | string
}

export interface GatewayHttpRoute {
  prefix: string
  exact?: boolean
  handler: (req: GatewayHttpRequest) => GatewayHttpResponse | null | undefined | Promise<GatewayHttpResponse | null | undefined>
}

export function createGateway(opts: GatewayOptions): Gateway {
  const host = opts.host ?? '127.0.0.1'
  const port = opts.port ?? 3088
  const distRoot = dirname(opts.distIndex)
  const maxPayload = opts.maxPayload ?? 1024 * 1024
  const maxConnections = opts.maxConnections ?? 64
  const drainTimeoutMs = opts.drainTimeoutMs ?? 2000
  const resolveRaw = (): Record<string, RawRouteFn> =>
    typeof opts.rawRoutes === 'function' ? opts.rawRoutes() : opts.rawRoutes ?? {}
  const resolvePost = (): Record<string, EndpointFn> =>
    typeof opts.postEndpoints === 'function' ? opts.postEndpoints() : opts.postEndpoints ?? {}
  const resolveHttpRoutes = (): GatewayHttpRoute[] =>
    typeof opts.httpRoutes === 'function' ? opts.httpRoutes() : opts.httpRoutes ?? []

  // In-flight HTTP responses. close() waits for this to reach 0 (bounded) so a
  // restart does not cut a frame in half — the shell's boot handshake is an HTTP
  // request too.
  let inFlight = 0
  let draining = false
  let closing: Promise<void> | null = null
  // Shutdown waiters: woken when an in-flight response finishes or a socket goes.
  const wakeups = new Set<() => void>()
  const notify = (): void => {
    for (const wake of wakeups) wake()
    wakeups.clear()
  }
  const waitFor = async (ready: () => boolean, deadline: number): Promise<void> => {
    while (!ready() && Date.now() < deadline) {
      await new Promise<void>((res) => {
        wakeups.add(res)
        const timer = setTimeout(() => { wakeups.delete(res); res() }, Math.max(1, deadline - Date.now()))
        timer.unref?.()
      })
    }
  }
  // Tracked so shutdown can close sockets gracefully (FIN) instead of destroying
  // them (which can reset a client that still has data to read).
  // `Duplex` because the upgrade event hands one over (see server.on('upgrade')).
  const sockets = new Set<Socket | Duplex>()
  const wsSockets = new Set<Duplex>()
  const requestDone = (): void => {
    inFlight--
    if (inFlight === 0) notify()
  }

  const handleRequest = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const url = new URL(req.url ?? '/', `http://${host}`)
    const pathname = decodeURIComponent(url.pathname)
    const postEndpoints = resolvePost()

    const needsAuth = opts.auth !== undefined && (pathname.startsWith('/api/') || pathname in postEndpoints)
    if (needsAuth && !tokenMatches(opts.auth!.token, presentedToken(url, req))) {
      res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }

    // ---- POST endpoints (request/response, e.g. MCP) --------------------------
    // The body is collected here (bounded by maxPayload) and handed to the
    // handler; the endpoint owns status line, headers and body of its response.
    const endpointHandler = req.method === 'POST' ? postEndpoints[pathname] : undefined
    if (pathname in postEndpoints && endpointHandler === undefined) {
      // A registered endpoint speaks POST only; anything else is told so.
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8', allow: 'POST' })
      res.end(JSON.stringify({ error: 'method not allowed' }))
      return
    }
    if (endpointHandler !== undefined) {
      void (async () => {
        const body = await new Promise<Buffer | 'too-large' | 'error'>((done) => {
          const chunks: Buffer[] = []
          let size = 0
          req.on('data', (chunk: Buffer) => {
            size += chunk.byteLength
            if (size > maxPayload) {
              req.removeAllListeners('data')
              req.resume() // drain what is in flight, then discard the rest
              done('too-large')
              return
            }
            chunks.push(chunk)
          })
          req.on('end', () => done(Buffer.concat(chunks)))
          req.on('error', () => done('error'))
        })
        if (body === 'too-large') {
          res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'payload too large' }))
          return
        }
        if (body === 'error') {
          res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'request aborted' }))
          return
        }
        let out: EndpointResponse
        try {
          out = await endpointHandler({ body: new Uint8Array(body), contentType: String(req.headers['content-type'] ?? '') })
        } catch (e) {
          // A broken endpoint must fail loudly but never take the host down.
          opts.onError?.(e, `POST ${pathname}`)
          if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'internal' }))
          return
        }
        const outBody = typeof out.body === 'string' ? Buffer.from(out.body, 'utf-8') : Buffer.from(out.body)
        res.writeHead(out.status ?? 200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': String(outBody.byteLength),
          ...(out.headers ?? {}),
        })
        res.end(outBody)
      })()
      return
    }

    const rawMatch = pathname.startsWith('/api/') ? pathname.slice('/api/'.length) : ''
    const rawRoutes = resolveRaw()
    if (rawMatch && rawMatch in rawRoutes) {
      const range = parseRange(req.headers.range)
      const route = rawRoutes[rawMatch]!(range ?? undefined)
      const body = route.body
      // No bytes is a 404 (unchanged). A range request that produced nothing is
      // one too: a 206 with an empty window would be nonsense.
      if (!body || (range !== null && body.byteLength === 0)) {
        res.writeHead(404)
        res.end('no data yet')
        return
      }
      const headers: Record<string, string> = {
        'content-type': 'application/octet-stream',
        'cache-control': 'no-store',
        ...(route.headers ?? {}),
      }
      // Only a route that declared a total can be sliced, so only it advertises
      // ranges — on the 200 as well, otherwise a client would never learn that
      // it may come back with a Range (browsers probe with a plain GET first).
      const seekable = route.totalSize !== undefined
      if (seekable) headers['accept-ranges'] = 'bytes'

      if (range !== null && seekable) {
        const total = route.totalSize!
        if (range.start >= total) {
          // Unsatisfiable: the client is told the real size so it can retry
          // sanely instead of guessing.
          res.writeHead(416, { ...headers, 'content-range': `bytes */${total}` })
          res.end()
          return
        }
        // Two producer shapes, told apart by length: a body shorter than the
        // declared total IS the requested window (already offset, possibly
        // clamped), while a full-length body means the producer ignored the
        // window — slice it here rather than resend bytes the client has.
        if (body.byteLength < total) {
          const end = range.start + body.byteLength - 1
          res.writeHead(206, {
            ...headers,
            'content-range': `bytes ${range.start}-${end}/${total}`,
            'content-length': String(body.byteLength),
          })
          res.end(body)
          return
        }
        const last = Math.min(range.end, total - 1)
        if (range.start === 0 && last === total - 1) {
          res.writeHead(200, headers)
          res.end(body)
          return
        }
        const slice = body.subarray(range.start, last + 1)
        res.writeHead(206, {
          ...headers,
          'content-range': `bytes ${range.start}-${last}/${total}`,
          'content-length': String(slice.byteLength),
        })
        res.end(slice)
        return
      }

      res.writeHead(200, headers)
      res.end(body)
      return
    }
    if (pathname === '/api/health') {
      // The probe runs BEFORE the status line is written: a throwing probe must
      // yield 500, not a 200 whose body happens to be an error object.
      const extra = opts.health ? opts.health() as Record<string, unknown> : {}
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, ...extra }))
      return
    }
    const httpRoutes = resolveHttpRoutes()
    if (httpRoutes.length > 0) {
      const exactMatch = httpRoutes.find((r) => r.exact && pathname === r.prefix)
      const prefixMatches = httpRoutes
        .filter((r) => !r.exact && (pathname === r.prefix || pathname.startsWith(r.prefix.endsWith('/') ? r.prefix : `${r.prefix}/`)))
        .sort((a, b) => b.prefix.length - a.prefix.length)
      const matched = exactMatch ?? prefixMatches[0]
      if (matched) {
        if (opts.auth !== undefined && !tokenMatches(opts.auth.token, presentedToken(url, req))) {
          res.writeHead(401, { 'content-type': 'application/json; charset=utf-8' })
          res.end(JSON.stringify({ error: 'unauthorized' }))
          return
        }
        void (async () => {
          const method = (req.method ?? 'GET').toUpperCase()
          let body = new Uint8Array(0)
          if (method !== 'GET' && method !== 'HEAD') {
            const rawBody = await new Promise<Buffer | 'too-large' | 'error'>((done) => {
              const chunks: Buffer[] = []
              let size = 0
              req.on('data', (chunk: Buffer) => {
                size += chunk.byteLength
                if (size > maxPayload) {
                  req.removeAllListeners('data')
                  req.resume()
                  done('too-large')
                  return
                }
                chunks.push(chunk)
              })
              req.on('end', () => done(Buffer.concat(chunks)))
              req.on('error', () => done('error'))
            })
            if (rawBody === 'too-large') {
              res.writeHead(413, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ error: 'payload too large' }))
              return
            }
            if (rawBody === 'error') {
              res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
              res.end(JSON.stringify({ error: 'request aborted' }))
              return
            }
            body = new Uint8Array(rawBody)
          }
          let out: GatewayHttpResponse | null | undefined
          try {
            out = await matched.handler({ method, path: pathname, query: url.searchParams, headers: req.headers, body })
          } catch (e) {
            opts.onError?.(e, `${method} ${pathname}`)
            if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
            res.end(JSON.stringify({ error: 'internal' }))
            return
          }
          if (!out) {
            void serveStatic(pathname, res, distRoot, opts.distIndex, req.headers['accept-encoding'])
            return
          }
          const outBody = typeof out.body === 'string' ? Buffer.from(out.body, 'utf-8') : Buffer.from(out.body)
          res.writeHead(out.status ?? 200, {
            'content-length': String(outBody.byteLength),
            ...(out.headers ?? {}),
          })
          res.end(outBody)
        })()
        return
      }
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405)
      res.end()
      return
    }
    void serveStatic(pathname, res, distRoot, opts.distIndex, req.headers['accept-encoding'])
  }

  const server = http.createServer((req, res) => {
    if (opts.crossOriginIsolation === true) {
      // Set on EVERY response: the shell, the data plane and the health probe are all
      // part of the same document's isolation.
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
      res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    }
    if (draining) {
      // Refused instead of raced: a client reconnecting during shutdown learns to
      // come back, and the drain gets to finish.
      res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'connection': 'close' })
      res.end(JSON.stringify({ error: 'draining' }))
      return
    }
    inFlight++
    let counted = false
    const done = (): void => {
      if (counted) return
      counted = true
      requestDone()
    }
    res.on('finish', done)
    res.on('close', done)
    try {
      handleRequest(req, res)
    } catch (e) {
      // A capability's route producer (or health probe) threw. Answer 500 and
      // stay up: a broken capability must fail loudly, never take the host down.
      opts.onError?.(e, `${req.method ?? 'GET'} ${req.url ?? '/'}`)
      done()
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: 'internal' }))
    }
  })

  // ---- data plane: /stream (push) -------------------------------------------
  // Protocol (deliberately tiny, so any client can speak it):
  //   client -> {"type":"subscribe","channel":"preview.rgb"}
  //   server -> {"type":"meta","channel":...,"seq":N,"bytes":N,...}   (text)
  //             <binary payload>                                      (the frame)
  //             {"type":"dropped","channel":...,"count":N}            (backpressure)
  //             {"type":"error","message":...}
  const highWaterMark = opts.streamHighWaterMark ?? 8 * 1024 * 1024
  const resolveStreams = (): Record<string, StreamChannel> =>
    typeof opts.streams === 'function' ? opts.streams() : opts.streams ?? {}
  const subscribers = new Map<string, number>()
  const streamWss = new WebSocketServer({ noServer: true, maxPayload })
  streamWss.on('connection', (ws) => {
    let detach: (() => void) | null = null
    let channel = ''
    let seq = 0
    let dropped = 0

    const stop = (): void => {
      if (detach) detach()
      detach = null
      if (channel) subscribers.set(channel, Math.max(0, (subscribers.get(channel) ?? 1) - 1))
      channel = ''
    }

    ws.on('message', (raw) => {
      let msg: { type?: string; channel?: string }
      try {
        msg = JSON.parse(raw.toString()) as { type?: string; channel?: string }
      } catch {
        ws.send(JSON.stringify({ type: 'error', message: 'invalid json' }))
        return
      }
      if (msg.type === 'unsubscribe') {
        stop()
        return
      }
      if (msg.type !== 'subscribe' || typeof msg.channel !== 'string') {
        ws.send(JSON.stringify({ type: 'error', message: 'expected {type:"subscribe",channel}' }))
        return
      }
      const found = resolveStreams()[msg.channel]
      if (!found) {
        ws.send(JSON.stringify({ type: 'error', message: `unknown channel: ${msg.channel}` }))
        return
      }
      stop()
      channel = msg.channel
      subscribers.set(channel, (subscribers.get(channel) ?? 0) + 1)
      const sink: StreamSink = {
        send(meta, body): boolean {
          if (ws.readyState !== 1) return false // 1 == OPEN
          // Backpressure: a viewer that cannot keep up LOSES frames. Queueing an
          // ever-growing backlog in front of a live viewer is worse than dropping.
          if (ws.bufferedAmount > highWaterMark) {
            dropped++
            if (dropped === 1 || dropped % 30 === 0) {
              ws.send(JSON.stringify({ type: 'dropped', channel, count: dropped }))
            }
            return false
          }
          seq++
          ws.send(JSON.stringify({ type: 'meta', channel, seq, bytes: body.byteLength, ...meta }))
          ws.send(body)
          return true
        },
        subscribers: () => (ws.readyState === 1 ? 1 : 0),
        dropped: () => dropped,
      }
      detach = found.attach(sink)
    })
    ws.on('close', stop)
    ws.on('error', stop)
  })

  // Two WS endpoints on one HTTP server. Each `WebSocketServer` runs with
  // `noServer` because ws ABORTS (HTTP 400) any upgrade whose path it does not
  // own — with path-based servers the second endpoint would kill the first
  // endpoint's handshakes. One upgrade listener routes by pathname instead.
  const wss = new WebSocketServer({ noServer: true, maxPayload })
  // Resolved per request: a capability registered after boot is callable.
  const handle = (raw: string): Promise<string | undefined> =>
    makeServer(typeof opts.methods === 'function' ? opts.methods() : opts.methods)(raw)
  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      void (async () => {
        let resp: string | undefined
        try {
          resp = await handle(data.toString())
        } catch (e) {
          // A method map that throws while resolving (a capability mid-unload) or
          // an error escaping makeServer must not reject unhandled — Node turns
          // that into a process exit, i.e. one broken capability kills the host.
          opts.onError?.(e, 'ws /rpc')
          resp = JSON.stringify({
            jsonrpc: '2.0',
            id: null,
            error: { code: RpcCode.INTERNAL, message: e instanceof Error ? e.message : String(e) },
          })
        }
        if (resp !== undefined && ws.readyState === 1) ws.send(resp) // 1 == OPEN
      })()
    })
    ws.on('error', () => { /* client disconnected mid-flight; ignore */ })
  })

  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.on('close', () => {
      sockets.delete(socket)
      wsSockets.delete(socket)
      notify()
    })
  })

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', `http://${host}`)
    const pathname = url.pathname
    const target = pathname === '/rpc' ? wss : pathname === '/stream' ? streamWss : null
    if (!target || draining) {
      socket.destroy()
      return
    }
    // Connection budget is shared by both endpoints: /stream viewers are the
    // ones that can pile up (each holds a frame sink), so one cap covers both.
    if (wss.clients.size + streamWss.clients.size >= maxConnections) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    if (opts.auth !== undefined && !tokenMatches(opts.auth.token, presentedToken(url, req))) {
      // 401 before the handshake: an unauthenticated client learns why instead of
      // seeing a mysterious disconnect.
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
      socket.destroy()
      return
    }
    // From here on the socket speaks WS, not HTTP: excluded from the graceful
    // HTTP FIN in close() (it gets a 1001 close frame and its own force path).
    wsSockets.add(socket)
    target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req))
  })

  let resolveReady!: () => void
  let rejectReady!: (e: Error) => void
  const readyPromise = new Promise<void>((res, rej) => {
    resolveReady = res
    rejectReady = rej
  })

  const gateway: Gateway = {
    port(): number {
      const addr = server.address()
      return typeof addr === 'object' && addr ? addr.port : port
    },
    ready(): Promise<void> {
      return readyPromise
    },
    streamSubscribers(): Record<string, number> {
      return Object.fromEntries(subscribers)
    },
    broadcast(method, params): void {
      const msg = JSON.stringify({ jsonrpc: '2.0', method, params })
      for (const c of wss.clients) {
        if (c.readyState === 1) c.send(msg) // 1 == WebSocket.OPEN
      }
    },
    close(closeOpts): Promise<void> {
      // Idempotent: a listen failure, a signal and a fiber dispose all call this.
      if (closing !== null) return closing
      draining = true
      const drainMs = closeOpts?.drainMs ?? drainTimeoutMs
      const deadline = Date.now() + drainMs
      const waitUntil = async (t: number): Promise<void> => {
        const ms = t - Date.now()
        if (ms <= 0) return
        await new Promise<void>((res) => {
          const timer = setTimeout(res, ms)
          timer.unref?.()
        })
      }

      // 1. Say goodbye to live WS clients instead of killing the socket: 1001
      //    ("going away") reaches the UI as a clean disconnect, so it shows
      //    "reconnecting" instead of an unexplained drop.
      for (const c of [...wss.clients, ...streamWss.clients]) {
        try { c.close(1001, 'server shutting down') } catch { c.terminate() }
      }

      closing = (async () => {
        // 2. Let in-flight responses finish BEFORE touching the listener. This
        //    order is not cosmetic: server.close() runs closeIdleConnections()
        //    internally, and a connection whose response is still queued counts
        //    as closeable there — measured on Node 23, closing first delivered
        //    1.7 MB of a 64 MB body and reset the rest. New work is already
        //    refused (the `draining` check answers 503).
        await waitFor(() => inFlight === 0, deadline)

        // 3. Hang up gracefully: FIN (socket.end) rather than destroy, because a
        //    client may still hold bytes in its receive buffer that an RST
        //    discards. Upgraded sockets get their close handshake instead.
        for (const socket of sockets) {
          if (!wsSockets.has(socket)) socket.end()
        }
        await waitFor(() => sockets.size === 0, deadline)

        // 4. Stop accepting last: the listening socket closes here, so a restart
        //    can rebind the port as soon as close() resolves.
        let finished = false
        const closed = new Promise<void>((res) => server.close(() => { finished = true; res() }))
        await Promise.race([closed, waitUntil(deadline)])
        if (!finished) {
          // Someone refused to leave within the budget: make it explicit instead
          // of hanging shutdown forever.
          for (const c of wss.clients) c.terminate()
          for (const c of streamWss.clients) c.terminate()
          server.closeAllConnections?.()
          await Promise.race([closed, waitUntil(deadline)])
        }
        wss.close()
        streamWss.close()
      })()
      // Never reset to null: this gateway is one-shot, so a later close() gets the
      // settled promise instead of replaying shutdown against a closed server.
      return closing
    },
  }

  server.on('listening', () => resolveReady())
  server.on('error', (e) => rejectReady(e instanceof Error ? e : new Error(String(e))))
  server.listen(port, host)
  return gateway
}
