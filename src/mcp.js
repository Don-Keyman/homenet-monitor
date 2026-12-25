// A small connector (Model Context Protocol, over stdin/stdout) so Claude apps on the PC can ask the monitor questions.
// It talks to the monitor's own local page and only reads. No dependencies.
import { createInterface } from 'node:readline';
import { TOOLS, runTool, UNTRUSTED_NOTE } from './tools.js';

export function httpApi(base) {
  const get = async (path) => { const r = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(`The monitor answered ${r.status}`); return r.json(); };
  return { snapshot: () => get('/api/snapshot'), history: (link, hours) => get(`/api/history?link=${encodeURIComponent(link)}&hours=${encodeURIComponent(hours)}`) };
}

/** Handles one JSON-RPC message. Returns the reply object, or null for notifications. */
export async function handleRpc(msg, api) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Invalid request');
  if (msg.id === undefined) return null; // notification
  switch (msg.method) {
    case 'initialize':
      return reply({ protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'homenet-monitor', version: '0.1.0' }, instructions: `Read-only view of the home network monitor running on this PC. Start with get_overview. ${UNTRUSTED_NOTE}` });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema, annotations: { readOnlyHint: true } })) });
    case 'tools/call': {
      const name = msg.params?.name;
      if (!TOOLS.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
      try { return reply({ content: [{ type: 'text', text: UNTRUSTED_NOTE }, { type: 'text', text: await runTool(name, msg.params?.arguments || {}, api) }] }); }
      catch (e) { return reply({ content: [{ type: 'text', text: `The monitor could not be read: ${String(e && e.message || e).split('\n')[0].slice(0, 160)}. Is the monitor running?` }], isError: true }); }
    }
    default: return fail(-32601, `Method not found: ${msg.method}`);
  }
}

export function serveStdio({ base = 'http://127.0.0.1:8787', input = process.stdin, output = process.stdout } = {}) {
  const api = httpApi(base);
  createInterface({ input }).on('line', async (line) => {
    if (!line.trim()) return;
    let msg; try { msg = JSON.parse(line); } catch { output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`); return; }
    const res = await handleRpc(msg, api);
    if (res) output.write(`${JSON.stringify(res)}\n`);
  });
}
