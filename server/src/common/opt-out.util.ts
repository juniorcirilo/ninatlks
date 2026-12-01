/**
 * Detecção de pedido de opt-out em texto livre (WhatsApp, transcrição de
 * ligação) — diferente do SMS (twilio-sms.service.ts), que casa só a
 * primeira palavra porque opera por palavra-chave de carrier (STOP/PARAR).
 * Aqui o contato fala livremente ("pode tirar meu número da lista?"), então
 * o casamento é por substring em qualquer parte da frase, sem acento.
 */
const OPT_OUT_PHRASES = [
  'nao me ligue',
  'pare de ligar',
  'parem de ligar',
  'nao ligue mais',
  'nao quero mais ligacoes',
  'nao quero mais mensagens',
  'tira meu numero',
  'tire meu numero',
  'retira meu numero',
  'remove meu numero',
  'remover da lista',
  'descadastrar',
  'descadastre',
  'descadastro',
  'nao perturbe',
  'pare de me chamar',
  'pare de mandar mensagem',
  'nao mande mais mensagem',
  'bloquear este numero',
  'cancelar inscricao',
  'nao quero ser contatado',
  'nao quero ser contatada',
];

function stripAccents(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

export function detectOptOutPhrase(text: string | null | undefined): boolean {
  if (!text) return false;
  const normalized = stripAccents(text);
  return OPT_OUT_PHRASES.some((phrase) => normalized.includes(phrase));
}
