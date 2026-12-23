import { formatDate, formatDueDate, formatTime } from "@/lib/format";
import { formatMoney, saleNumber } from "@/lib/money";

/* Textos das mensagens (WhatsApp: *negrito*, _itálico_). Funções puras, para teste; os dados vêm do worker. Listas longas
 * são cortadas para a mensagem caber numa tela e não parecer spam. */

const LIST_LIMIT = 15;
const money = (cents: number) => formatMoney(cents).replace(/ /g, " ");
const list = (lines: string[]) => lines.length > LIST_LIMIT
  ? [...lines.slice(0, LIST_LIMIT), `… e mais ${lines.length - LIST_LIMIT}`]
  : lines;
const footer = "_Coliseon PDV · avisos automáticos_";
/** Linha com o link para a tela do sistema (omitida quando não há APP_URL). */
const linkLine = (link?: string | null) => link ? `👉 Ver no sistema: ${link}` : null;

/** Junta as linhas: descarta as omitidas (null/false), deixa uma só linha em branco entre blocos e nenhuma nas pontas. */
export function compose(lines: (string | null | false | undefined)[]) {
  const kept = lines.filter((line): line is string => typeof line === "string");
  const out: string[] = [];
  for (const line of kept) if (line !== "" || (out.length && out[out.length - 1] !== "")) out.push(line);
  while (out.length && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

export type SaleNotice = {
  storeName: string; saleId: number; createdAt: Date | string; operatorName: string; totalCents: number; discountCents: number;
  payments: { method: string; cents: number }[]; items: { name: string; quantity: number }[]; comandaNumber?: number | null; comandaPlayer?: string | null;
  link?: string | null;
};

export function saleMessage(sale: SaleNotice) {
  const items = list(sale.items.map((item) => `• ${item.name}${item.quantity > 1 ? ` ×${item.quantity}` : ""}`));
  return compose([
    `🛒 *Nova venda* · ${sale.storeName}`,
    `${saleNumber(sale.saleId)} · ${formatTime(sale.createdAt)} · *${money(sale.totalCents)}*`,
    sale.payments.length > 0 && sale.payments.map((payment) => `${payment.method} ${money(payment.cents)}`).join(" · "),
    sale.discountCents > 0 && `Desconto: ${money(sale.discountCents)}`,
    `Operador: ${sale.operatorName}${sale.comandaNumber ? ` · Comanda ${String(sale.comandaNumber).padStart(4, "0")}` : ""}`,
    !!sale.comandaNumber && !!sale.comandaPlayer && `Cliente da comanda: *${sale.comandaPlayer}*`,
    "",
    ...items,
    "",
    linkLine(sale.link),
  ]);
}

export type DailySummary = {
  storeName: string; date: string; count: number; totalCents: number; discountCents: number; canceled: number;
  payments: { method: string; cents: number }[];
  /** Pedido antes do fim do dia: o título diz até que horas o resumo vai. */
  until?: Date | string | null;
  link?: string | null;
};

export function dailySummaryMessage(summary: DailySummary) {
  const title = summary.until
    ? `📊 *Vendas de hoje até ${formatTime(summary.until)}* · ${summary.storeName} · ${formatDueDate(summary.date)}`
    : `📊 *Resumo do dia* · ${summary.storeName} · ${formatDueDate(summary.date)}`;
  if (!summary.count) return compose([title, "", "Nenhuma venda hoje.", summary.canceled > 0 && `Canceladas: ${summary.canceled}`, "", linkLine(summary.link), footer]);
  return compose([
    title,
    "",
    `Vendas: *${summary.count}* · Total: *${money(summary.totalCents)}*`,
    `Ticket médio: ${money(Math.round(summary.totalCents / summary.count))}`,
    summary.discountCents > 0 && `Descontos: ${money(summary.discountCents)}`,
    summary.canceled > 0 && `Canceladas: ${summary.canceled}`,
    "",
    ...summary.payments.map((payment) => `• ${payment.method}: ${money(payment.cents)}`),
    "",
    linkLine(summary.link),
    footer,
  ]);
}

export type PayableLine = { counterparty: string; description: string; dueDate: string; openCents: number };

export function payablesMessage(storeName: string, today: string, dueToday: PayableLine[], overdue: PayableLine[], link?: string | null) {
  const line = (item: PayableLine, withDate: boolean) => `• ${item.counterparty} · ${money(item.openCents)}${withDate ? ` · venceu ${formatDueDate(item.dueDate)}` : ""}`;
  const sum = (items: PayableLine[]) => items.reduce((total, item) => total + item.openCents, 0);
  return compose([
    `💸 *Contas a pagar* · ${storeName} · ${formatDueDate(today)}`,
    ...(dueToday.length ? ["", `*Vencem hoje* (${dueToday.length}) · ${money(sum(dueToday))}`, ...list(dueToday.map((item) => line(item, false)))] : []),
    ...(overdue.length ? ["", `*Atrasadas* (${overdue.length}) · ${money(sum(overdue))}`, ...list(overdue.map((item) => line(item, true)))] : []),
    "",
    "Dê baixa em Financeiro quando pagar.",
    linkLine(link),
    footer,
  ]);
}

export type StockLine = { name: string; quantity: number; minimum: number };

export function lowStockMessage(storeName: string, products: StockLine[], link?: string | null) {
  return compose([
    `⚠️ *Estoque baixo* · ${storeName}`,
    "",
    ...list(products.map((product) => `• ${product.name}: ${product.quantity} (mínimo ${product.minimum})`)),
    "",
    linkLine(link),
  ]);
}

export function outOfStockMessage(storeName: string, products: { name: string }[], link?: string | null) {
  return compose([
    `⛔ *Estoque zerado* · ${storeName}`,
    "",
    ...list(products.map((product) => `• ${product.name}`)),
    "",
    linkLine(link),
  ]);
}

export type InvoiceNotice = { issuerName: string | null; number: string | null; totalCents: number | null; issueAt: Date | string | null };

export function newInvoicesMessage(storeName: string, invoices: InvoiceNotice[], link?: string | null) {
  const line = (invoice: InvoiceNotice) => [
    invoice.issuerName ?? "Emitente não informado",
    invoice.number ? `NF ${invoice.number}` : null,
    invoice.totalCents !== null ? money(invoice.totalCents) : null,
    invoice.issueAt ? `emitida em ${formatDate(invoice.issueAt)}` : null,
  ].filter(Boolean).join(" · ");
  return compose([
    invoices.length === 1 ? `🧾 *Nova nota fiscal* · ${storeName}` : `🧾 *${invoices.length} notas fiscais novas* · ${storeName}`,
    "",
    ...list(invoices.map((invoice) => `• ${line(invoice)}`)),
    "",
    link ? linkLine(link) : "Confira em Fiscal > Notas fiscais.",
  ]);
}

export function confirmationMessage(contactName: string, accountName: string, notices: string[], stores: string[]) {
  return [
    `✅ Olá, ${contactName}! Este número vai receber avisos de *${accountName}* pelo Coliseon PDV.`,
    "",
    `Avisos: ${notices.length ? notices.join(", ") : "nenhum por enquanto"}.`,
    `Lojas: ${stores.length ? stores.join(", ") : "todas"}.`,
    "",
    "Para mudar ou parar, o responsável pela loja ajusta em Configurações > Avisos no WhatsApp.",
  ].join("\n");
}

export function testMessage(contactName: string, accountName: string) {
  return `🔔 Teste de aviso de *${accountName}* para ${contactName}. Se chegou, está tudo certo com este número.`;
}
