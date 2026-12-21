import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEAM_TOOLS } from './mcp-tools';

// The team assistant's plugin bundles the read tools; the send goes only
// through its own two-step tool (equipe_mensagem_paciente).
const dir = join(process.cwd(), 'integrations', 'hermes', 'tomcrm-equipe');
const SEND = 'equipe_enviar_pelo_atendimento';

describe('Hermes plugin tomcrm-equipe', () => {
  it('tools.json traz as leituras que o CRM serve, sem o envio direto', () => {
    const bundled = JSON.parse(readFileSync(join(dir, 'tools.json'), 'utf8'));
    expect(bundled).toEqual(
      JSON.parse(JSON.stringify(TEAM_TOOLS.filter((t) => t.name !== SEND)))
    );
  });

  it('plugin.yaml declara as leituras e a mensagem com confirmação', () => {
    const yaml = readFileSync(join(dir, 'plugin.yaml'), 'utf8');
    const declared = [...yaml.matchAll(/^\s+- (\w+)$/gm)]
      .map((m) => m[1])
      .filter((n) => n !== 'pre_llm_call');
    expect(declared).toEqual([
      ...TEAM_TOOLS.filter((t) => t.name !== SEND).map((t) => t.name),
      'equipe_mensagem_paciente',
    ]);
  });
});
