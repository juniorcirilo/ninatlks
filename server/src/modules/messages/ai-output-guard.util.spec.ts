import { looksEnglish, unsafeAiOutput } from './ai-output-guard.util';

const LEAK = `## Objective - Generate the next short response from the attendant (virtual agent) in Portuguese
## Work State
### Completed
- Provided detailed call script and constraints.
The previous request exceeded the provider's size limit due to large media attachments.`;

describe('unsafeAiOutput', () => {
  it('bloqueia o resumo de compactação que vazou', () => {
    expect(unsafeAiOutput(LEAK)).toBe('resumo_de_contexto');
  });
  it('bloqueia erro de provedor', () => {
    expect(unsafeAiOutput('Error: the prompt is too long for this model')).toBe(
      'erro_de_provedor',
    );
  });
  it('bloqueia JSON bruto', () => {
    expect(unsafeAiOutput('{"role":"assistant","content":"oi"}')).toBe(
      'json_bruto',
    );
    expect(unsafeAiOutput('[1,2,3]')).toBe('json_bruto');
  });
  it('bloqueia nome de ferramenta', () => {
    expect(unsafeAiOutput('vou acionar transfer_to_number agora')).toBe(
      'nome_de_ferramenta',
    );
  });
  it('bloqueia inglês inesperado, mas libera quando permitido', () => {
    const en =
      'Thank you for reaching out, we will check the details of your order and get back to you as soon as we can';
    expect(looksEnglish(en)).toBe(true);
    expect(unsafeAiOutput(en)).toBe('ingles_inesperado');
    expect(unsafeAiOutput(en, { allowEnglish: true })).toBeNull();
  });
  it('libera respostas normais em português', () => {
    expect(
      unsafeAiOutput(
        'Olá! Claro, posso te ajudar com o orçamento do vidro temperado. Qual o prazo da obra?',
      ),
    ).toBeNull();
    expect(unsafeAiOutput('Combinado, obrigado!')).toBeNull();
  });
});
