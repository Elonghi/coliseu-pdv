/* Avisos que o lojista pode escolher para cada contato. A lista também está nas checagens do banco (migração 0024). */
export const noticeKinds = ["SALE", "DAILY_SUMMARY", "PAYABLES_DUE", "LOW_STOCK", "OUT_OF_STOCK", "NEW_INVOICE"] as const;
export type NoticeKind = typeof noticeKinds[number];

/** Tipos de mensagem da fila: os avisos e as mensagens do próprio cadastro (confirmação do número e teste). */
export type MessageKind = NoticeKind | "CONFIRMATION" | "TEST";

export const noticeOptions: { kind: NoticeKind; label: string; description: string }[] = [
  { kind: "SALE", label: "Cada venda", description: "Uma mensagem por venda concluída, com total, pagamento e itens." },
  { kind: "DAILY_SUMMARY", label: "Resumo do dia", description: "À noite, o total vendido, o número de vendas e as formas de pagamento." },
  { kind: "PAYABLES_DUE", label: "Contas a pagar", description: "De manhã, as contas a pagar que vencem hoje e as atrasadas (só se houver)." },
  { kind: "LOW_STOCK", label: "Estoque baixo", description: "Quando um produto fica no estoque mínimo ou abaixo (campo Estoque mínimo do produto)." },
  { kind: "OUT_OF_STOCK", label: "Estoque zerado", description: "Quando um produto acaba." },
  { kind: "NEW_INVOICE", label: "Nova nota fiscal", description: "Quando chega pela SEFAZ uma nota emitida para a loja." },
];

export const noticeLabel = (kind: string) => noticeOptions.find((option) => option.kind === kind)?.label
  ?? ({ CONFIRMATION: "Confirmação do número", TEST: "Mensagem de teste" } as Record<string, string>)[kind] ?? kind;

export const isNoticeKind = (value: string): value is NoticeKind => (noticeKinds as readonly string[]).includes(value);

/** Horários dos avisos diários (fuso de São Paulo). Podem mudar por variável de ambiente no worker. */
export const dailyHours = () => ({
  payables: hour(process.env.WHATSAPP_PAYABLES_HOUR, 8),
  summary: hour(process.env.WHATSAPP_SUMMARY_HOUR, 21),
});
const hour = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : fallback;
};
