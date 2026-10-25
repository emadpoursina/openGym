/* The MCP server itself — one McpServer with every tool registered, independent of transport.
   index.js connects it to stdio (the default: the LLM client spawns us) or http.js connects a
   fresh instance per request to the Streamable HTTP transport. Registration is identical in both
   so a client sees the same nine tools whichever way it reaches us. */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { TOOLS } from './tools.js'

export function createMcpServer() {
  const server = new McpServer({
    name: 'opengym',
    version: '0.1.0'
  })

  for (const t of TOOLS) {
    server.tool(
      t.name,
      t.description,
      t.schema,
      async (params) => {
        try {
          const result = t.handler(params || {})
          return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
        } catch (err) {
          const code = err.code || 'ERROR'
          return {
            isError: true,
            content: [{ type: 'text', text: `${code}: ${err.message}` }]
          }
        }
      }
    )
  }

  return server
}
