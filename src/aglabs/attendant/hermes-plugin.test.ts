import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AGENDA_TOOLS, ORDER_TOOLS } from './mcp-tools';

// Each module has its Hermes plugin. It bundles the tool definitions so the
// agent starts without the network; they must stay identical to what the CRM
// serves (tools/list).
const plugins = [
  ['tomcrm-agenda', AGENDA_TOOLS],
  ['tomcrm-pedidos', ORDER_TOOLS],
] as const;

describe.each(plugins)('Hermes plugin %s', (plugin, tools) => {
  const dir = join(process.cwd(), 'integrations', 'hermes', plugin);

  it('tools.json é igual às ferramentas que o CRM serve', () => {
    const bundled = JSON.parse(readFileSync(join(dir, 'tools.json'), 'utf8'));
    expect(bundled).toEqual(JSON.parse(JSON.stringify(tools)));
  });

  it('plugin.yaml declara as mesmas ferramentas', () => {
    const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8');
    const declared = [...yaml.matchAll(/^\s+- (\w+)$/gm)].map((m) => m[1]);
    expect(declared).toEqual(tools.map((t) => t.name));
  });
});
