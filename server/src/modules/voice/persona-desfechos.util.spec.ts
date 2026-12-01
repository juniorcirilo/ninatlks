import {
  buildDesfechosPromptBlock,
  chooseDesfecho,
  personaDesfechos,
  spokenAgentName,
} from './persona-desfechos.util';
import { fillMissingDynamicVariables } from '../jobs/processors/el-outbound-cron.util';

const config = {
  nome_falado: 'Sofia',
  desfechos: [
    { code: 'obra', categoria: 'qualified', prioridade: 1 },
    {
      code: 'transferido',
      categoria: 'escalated',
      prioridade: 2,
      substituivel: true,
    },
    { code: 'retorno', categoria: 'callback', prioridade: 4 },
    {
      code: 'bloqueio',
      categoria: 'not_interested',
      prioridade: 6,
      bloquear: true,
    },
  ],
};
const [obra, transferido, retorno, bloqueio] = personaDesfechos(config);

describe('persona desfechos', () => {
  it('usa o nome falado e cai no nome da persona', () => {
    expect(spokenAgentName({ name: 'Sofia SDR', config })).toBe('Sofia');
    expect(spokenAgentName({ name: 'Larrisa', config: {} })).toBe('Larrisa');
    expect(spokenAgentName({})).toBe('Nina');
  });

  it('não define desfechos para quem não configurou', () => {
    expect(personaDesfechos({})).toEqual([]);
    expect(personaDesfechos(null)).toEqual([]);
  });

  it('mantém o desfecho mais valioso', () => {
    expect(chooseDesfecho(obra, transferido).code).toBe('obra');
    expect(chooseDesfecho(obra, retorno).code).toBe('obra');
    expect(chooseDesfecho(retorno, obra).code).toBe('obra');
  });

  it('troca "transferido" quando a transferência falha', () => {
    expect(chooseDesfecho(transferido, retorno).code).toBe('retorno');
  });

  it('bloqueio vence a prioridade e não é desfeito', () => {
    expect(chooseDesfecho(obra, bloqueio).code).toBe('bloqueio');
    expect(chooseDesfecho(bloqueio, obra).code).toBe('bloqueio');
  });

  it('lista os códigos no prompt', () => {
    expect(buildDesfechosPromptBlock([transferido, obra])).toMatch(
      /obra[\s\S]*transferido/,
    );
  });

  it('completa variáveis citadas e não enviadas', () => {
    expect(
      fillMissingDynamicVariables(
        { lead_name: 'Ana' },
        '{{lead_name}} {{ultimo_produto}}',
      ),
    ).toEqual({ lead_name: 'Ana', ultimo_produto: '', telefone_atendente: '' });
  });
});
