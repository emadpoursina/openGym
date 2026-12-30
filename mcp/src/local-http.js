/* Streamable HTTP on loopback — the opt-in `--http` mode of index.js. Not http.js, which is the
   container's endpoint with scoped tokens (docs/MCP_REMOTE.md): this one reads ./data directly and
   asks for no token, so it lists the read tools only. stdio stays the default because a client
   that can spawn the process needs no socket, no port and no keep-alive; this mode exists for the
   client that *can't* spawn it, which today means an agent running inside a Docker container
   (Hermes) that has no view of this repo's files. It stays as small as the stdio path: node:http,
   one route, loopback-bound by default so the boundary is still the machine you're on.

   Stateless on purpose: a fresh transport per POST, no mcp-session-id, no GET stream, nothing to
   reap when a client disappears. Nothing per-session exists to hold — tools read ./data on every
   call — so a client that reconnects just POSTs again, and a half-open socket costs one request.
   enableJsonResponse answers with application/json instead of an SSE stream per response, which
   keeps every answer a single curl-able round trip. */
import http from 'node:http'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { buildServer } from './server.js'

export const MCP_PATH = '/mcp'
// No token, so nothing that writes: every category at 'view'.
const READ_ONLY = { plans: 'view', workouts: 'view', bodyweight: 'view', measurements: 'view' }

function reply(res, status, payload, headers = {}) {
  if (res.writableEnded) return
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(payload === undefined ? undefined : JSON.stringify(payload))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function handleMcpPost(req, res) {
  let body
  const contentType = req.headers['content-type'] || ''
  if (contentType.includes('application/json')) {
    let raw
    try {
      raw = JSON.parse((await readBody(req)).toString('utf8'))
    } catch (e) {
      return reply(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: `parse error: ${e.message}` } })
    }
    body = raw
  }
  // No content-type: hand the raw stream to the transport, which reads it as JSON-RPC.

  const server = buildServer({ scopes: READ_ONLY })
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,   // stateless: never issue or require mcp-session-id
    enableJsonResponse: true
  })
  // The client may hang up mid-call (a gateway restarting, a browser tab closing); closing the
  // server with the response tears the transport down instead of leaking it per request.
  res.on('close', () => { server.close().catch(() => {}) })

  await server.connect(transport)
  await transport.handleRequest(req, res, body)
}

export function startHttpServer({ host = '127.0.0.1', port = 8765, path = MCP_PATH } = {}) {
  const server = http.createServer((req, res) => {
    const { pathname } = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
    Promise.resolve()
      .then(async () => {
        if (pathname !== path) {
          return reply(res, 404, { error: `not found — this openGym MCP server serves ${path}` })
        }
        // DNS rebinding: a web page is turned away, as in http.js. An agent sends no Origin.
        if (req.headers.origin) return reply(res, 403, { error: 'origin not allowed' })
        if (req.method === 'POST') return handleMcpPost(req, res)
        // Stateless: there is no server-initiated SSE stream to GET and no session to DELETE.
        return reply(res, 405, { error: 'method not allowed — POST only' }, { allow: 'POST' })
      })
      .catch((e) => {
        // A client that vanished mid-request is normal; anything else belongs on stderr next to
        // the profile line the operator already reads.
        if (e && (e.code === 'ECONNRESET' || e.code === 'EPIPE' || e.code === 'ERR_STREAM_WRITE_AFTER_END')) return
        console.error(`[opengym-mcp] http: ${e && e.stack ? e.stack : e}`)
        reply(res, 500, { error: 'internal error' })
      })
  })

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve(server))
  })
}
