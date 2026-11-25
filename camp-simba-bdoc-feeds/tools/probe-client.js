#!/usr/bin/env node
// Connectivity probe: connects over MCP Streamable HTTP, lists tools/resources,
// pulls the COP, subscribes to a few feeds and prints update notifications.
//   node tools/probe-client.js [http://127.0.0.1:8787/mcp] [seconds]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';

const url = new URL(process.argv[2] ?? 'http://127.0.0.1:8787/mcp');
const seconds = Number(process.argv[3] ?? 15);

const client = new Client({ name: 'bdoc-probe', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(url));
console.log('connected:', client.getServerVersion());

const tools = await client.listTools();
console.log('tools:', tools.tools.map((t) => t.name).join(', '));
const resources = await client.listResources();
console.log('resources:', resources.resources.map((r) => r.uri).join(', '));

const cop = await client.callTool({ name: 'get_common_operating_picture', arguments: {} });
const c = cop.structuredContent;
console.log(`FPCON ${c.installation.fpcon} | air ${c.air.tracks} | surface ${c.maritime.tracks} | ground ${c.ground.detections} | ISR ${c.isr.platform} ${c.isr.status} | PR ${c.personnel_recovery.incident_id ?? c.personnel_recovery.status}`);

const counts = {};
client.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => {
  counts[n.params.uri] = (counts[n.params.uri] ?? 0) + 1;
});
for (const uri of ['simba://feeds/air_surveillance', 'simba://feeds/personnel_recovery', 'simba://events/recent']) {
  await client.subscribeResource({ uri });
}

let cursor;
const end = Date.now() + seconds * 1000;
while (Date.now() < end) {
  const r = await client.callTool({ name: 'poll_updates', arguments: { cursor, timeout_ms: 5000 } });
  const u = r.structuredContent;
  cursor = u.cursor;
  for (const e of u.events) console.log(`  EVENT ${e.dtg} ${e.precedence} ${e.category}: ${e.title}`);
  for (const m of u.chat) console.log(`  CHAT  ${m.room} <${m.from}> ${m.text}`);
  if (u.feeds_changed.length) console.log(`  feeds changed: ${u.feeds_changed.map((f) => `${f.feed}#${f.seq}`).join(' ')}`);
}
console.log('resource update notifications received:', counts);
await client.close();
