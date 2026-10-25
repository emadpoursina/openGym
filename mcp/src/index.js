#!/usr/bin/env node
/* openGym MCP server — stdio by default: the LLM client (Claude Desktop, Cursor, …) spawns this
   process locally, talks JSON-RPC over stdin/stdout, tears it down when the session ends. No
   extra container, no new outbound network — your data stays in a folder you control.

   `--http` switches to the Streamable HTTP transport (src/http.js) for a client that cannot spawn
   the process — an agent inside a Docker container, for instance — while keeping the same tools
   and the same single read-only profile. */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createMcpServer } from './server.js'
import { startHttpServer, MCP_PATH } from './http.js'
import { init, getUser } from './state.js'

const args = process.argv.slice(2)

function flagValue(name) {
  const i = args.findIndex(a => a === `--${name}` || a.startsWith(`--${name}=`))
  if (i === -1) return undefined
  const inline = args[i].slice(name.length + 3)
  // '' for a flag with neither an inline nor a following value — portFrom() then rejects it
  // rather than silently falling back to the default port.
  return inline || args[i + 1] || ''
}

// Numbers only, and never 0 (0 would mean "any free port", which the caller has no way to learn).
function portFrom(value, fallback) {
  if (value === undefined) return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    console.error(`[opengym-mcp] bad port ${JSON.stringify(value)} — use 1-65535`)
    process.exit(1)
  }
  return n
}

const httpMode = args.includes('--http')
const HOST = process.env.OPENGYM_MCP_HOST || '127.0.0.1'
const PORT = portFrom(flagValue('port') ?? process.env.OPENGYM_MCP_PORT, 8765)

// Fail fast on bad config so a misnamed OPENGYM_DATA doesn't silently answer every call with
// the no-state sentinel. Always register every tool so the LLM sees the full list at
// handshake, even when state didn't resolve.
try {
  init()
  const u = getUser()
  console.error(`[opengym-mcp] serving profile ${u.name} (${u.id})`)
} catch (e) {
  console.error(`[opengym-mcp] ${e.message}`)
  // Don't exit — keep the tool listings up so the user sees a useful error after fixing their
  // env and restarting.
}

if (httpMode) {
  const server = await startHttpServer({ host: HOST, port: PORT })
  const addr = server.address()
  console.error(`[opengym-mcp] Streamable HTTP on http://${HOST}:${addr.port}${MCP_PATH}`)
  if (HOST === '127.0.0.1') {
    console.error('[opengym-mcp] loopback only — a container reaches it at http://host.docker.internal:' + addr.port + MCP_PATH)
  }
} else {
  const server = createMcpServer()
  const transport = new StdioServerTransport()
  await server.connect(transport)
  // Process stays alive serving JSON-RPC over stdio until the LLM client disconnects.
}
