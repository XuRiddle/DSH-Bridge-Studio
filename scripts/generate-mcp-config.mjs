import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse((await fs.readFile(path.join(root, '.local/installations.json'), 'utf8')).replace(/^\uFEFF/, ''));
const node = path.join(config.wechatRoot, 'runtime/node/node.exe');
const bridge = path.join(config.qqRoot, 'dsh-qq-bridge/src');
const entries = [['snowluma', 'mcp-snowluma-safe.js'], ['snowluma-host', 'mcp-host-server.js'], ['web-search-safe', 'mcp-web-search-safe.js']];
const document = entries.map(([name, file]) => ({ insert: [{
  id: `mcp-${name}`,
  name: '@deepseek-ai/dsh-mcp-client',
  config: { serverName: name, transport: 'stdio', command: node, args: [path.join(bridge, file)], ...(name === 'snowluma' ? { toolCallTimeoutMs: 725000 } : {}) },
}] }));
await fs.writeFile(path.join(root, 'plugins/local-dsh-mcp/cordis.patch.yml'), JSON.stringify(document, null, 2) + '\n', 'utf8');
console.log('Generated local MCP patch. Review it before registering in DSH.');
