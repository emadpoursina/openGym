// Transport tests for the opt-in Streamable HTTP mode (src/local-http.js): a real socket and the same
// JSON-RPC handshake a remote client sends, so the shape a client that cannot spawn the process
// (an agent inside a Docker container) sees is pinned — stateless (no mcp-session-id), JSON
// answers rather than an SSE stream, the read tools and no other, and the method/path contract around the
// single route. State is seeded from demoSeed like tools.test.js; state.js caches module-
// globally, so seed before the server takes its first call.
import { describe, beforeAll, afterAll, test, expect } from 'vitest'
import { buildDemoState } from '../../frontend/src/lib/demoSeed.js'
import { _seedStateForTests } from '../src/state.js'
import { TOOLS } from '../src/tools.js'
import { startHttpServer, MCP_PATH } from '../src/local-http.js'

let http
let base

beforeAll(async () => {
  const s = buildDemoState()
  s.unit = 'kg'
  _seedStateForTests(s)
  http = await startHttpServer({ host: '127.0.0.1', port: 0 })
  base = `http://127.0.0.1:${http.address().port}`
})

afterAll(() => new Promise((resolve) => http.close(resolve)))

// Both content types on Accept and a JSON body are what the MCP SDKs send — the transport
// rejects anything else, so the headers here are part of the contract under test.
async function post(body, { path = MCP_PATH, raw, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...headers
    },
    body: raw !== undefined ? raw : JSON.stringify(body)
  })
  const text = await res.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* non-JSON body: the status line is the assertion */ }
  return {
    status: res.status,
    contentType: res.headers.get('content-type'),
    sessionId: res.headers.get('mcp-session-id'),
    json,
    text
  }
}

const initialize = () => post({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'vitest', version: '0' } }
})

describe('http transport', () => {
  test('answers initialize as a stateless JSON endpoint', async () => {
    const r = await initialize()
    expect(r.status).toBe(200)
    expect(r.contentType).toContain('application/json')
    expect(r.sessionId).toBeNull()          // no session to expire, resume or reap
    expect(r.json.result.serverInfo.name).toBe('opengym')
  })

  test('lists every read tool, and none that writes', async () => {
    await initialize()
    const r = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
    expect(r.status).toBe(200)
    const names = r.json.result.tools.map((t) => t.name)
    expect(names.sort()).toEqual(TOOLS.map((t) => t.name).sort())
    expect(names).not.toContain('log_workout')
  })

  test('answers a tool call with the same JSON payload stdio returns', async () => {
    await initialize()
    const r = await post({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'list_routines', arguments: {} }
    })
    expect(r.status).toBe(200)
    const payload = JSON.parse(r.json.result.content[0].text)
    expect(Array.isArray(payload.routines)).toBe(true)
    expect(payload.routines.length).toBeGreaterThan(0)
    expect(r.json.result.isError).toBeUndefined()
  })

  test('accepts the initialized notification with 202 and no body', async () => {
    await initialize()
    const r = await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
    expect(r.status).toBe(202)
    expect(r.text).toBe('')
  })

  test('reports a tool failure as a result, not a transport error', async () => {
    await initialize()
    const r = await post({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'get_workout', arguments: { workout_id: 'no-such-session' } }
    })
    expect(r.status).toBe(200)
    expect(r.json.result.isError).toBe(true)
    expect(r.json.result.content[0].text).toMatch(/^ENOENT: no workout with id/)
  })

  test('POST only: GET and DELETE on the route answer 405', async () => {
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(base + MCP_PATH, { method })
      expect(res.status).toBe(405)
      expect(res.headers.get('allow')).toBe('POST')
    }
  })

  test('a web page on another origin is turned away', async () => {
    const r = await post({ jsonrpc: '2.0', id: 7, method: 'tools/list' }, { headers: { origin: 'http://evil.example' } })
    expect(r.status).toBe(403)
  })

  test('anything other than the MCP route answers 404', async () => {
    const r = await post({ jsonrpc: '2.0', id: 5, method: 'tools/list' }, { path: '/nope' })
    expect(r.status).toBe(404)
    expect(r.json.error).toContain(MCP_PATH)
  })

  test('rejects a body that is not JSON with a parse error', async () => {
    const r = await post(null, { raw: '{not json' })
    expect(r.status).toBe(400)
    expect(r.json.error.code).toBe(-32700)
  })

  test('rejects a missing Accept header per the transport spec', async () => {
    const res = await fetch(base + MCP_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' })
    })
    expect(res.status).toBe(406)
  })
})
