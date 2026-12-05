import { readSettings } from '../server/config.mjs';
import { McpPayments } from '../server/mcp.mjs';

try {
  const settings = await readSettings();
  settings.origin = 'http://127.0.0.1:' + settings.port;
  const orgId = process.argv[2] || settings.orgs.keys().next().value;
  const org = settings.orgs.get(orgId);
  if (!org) throw new Error('Unknown organization');
  const schemas = await new McpPayments(settings).smoke(org);
  console.log(JSON.stringify({ kind: 'tools/list', mode: settings.mode, org: orgId, schemas }, null, 2));
} catch (error) {
  console.error('MCP readiness failed:', error.code || error.name);
  process.exitCode = 1;
}
