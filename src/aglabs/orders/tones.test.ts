import { describe, expect, it } from 'vitest';
import { QUEUE_STAGES, STATUS_LABEL_KEY } from './domain';
import { orderTone, STATUS_TONE, TONES } from './tones';

describe('cores das etapas', () => {
  it('cada etapa aberta tem uma cor própria', () => {
    const open = Object.values(QUEUE_STAGES).map(([first]) => first);
    const buttons = open.map((s) => TONES[STATUS_TONE[s]].button);
    expect(new Set(buttons).size).toBe(open.length);
  });

  it('registros legados não ganham etapas ou cores próprias', () => {
    expect(QUEUE_STAGES.novos).toContain('pagamento_pendente');
    expect(QUEUE_STAGES.producao).toContain('confirmado');
    expect(STATUS_LABEL_KEY.pagamento_pendente).toBe(STATUS_LABEL_KEY.recebido);
    expect(STATUS_LABEL_KEY.confirmado).toBe(STATUS_LABEL_KEY.em_producao);
    expect(STATUS_TONE.pagamento_pendente).toBe(STATUS_TONE.recebido);
  });

  it('alteração pendente vem antes da etapa, exceto em pedido encerrado', () => {
    expect(orderTone('confirmado', true)).toBe('change');
    expect(orderTone('confirmado', false)).toBe('production');
    expect(orderTone('concluido', true)).toBe('done');
  });
});
