import type { PoolClient } from "pg";
import { systemLink } from "@/modules/whatsapp/links";
import { dailySummaryMessage, payablesMessage, type PayableLine } from "@/modules/whatsapp/render";

/* Avisos montados a partir do dia (e não de um fato): contas a pagar e vendas do dia. O worker usa às 8h e às 21h; o botão
 * "Enviar agora" da tela de avisos usa na hora. As consultas filtram pela loja; quem chama garante o acesso (o worker é o
 * dono do banco; a tela roda no escopo da loja). */

type Queryable = Pick<PoolClient, "query">;
export type StoreRef = { id: string; name: string };
export const TIME_ZONE = "America/Sao_Paulo";

/** Data (AAAA-MM-DD) e hora no fuso de São Paulo. */
export function localParts(date: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/** Contas a pagar que vencem no dia e as atrasadas, ou null se não há nenhuma. */
export async function payablesNotice(db: Queryable, store: StoreRef, date: string) {
  const rows = (await db.query<{ counterparty_name: string; description: string; due_date: string; open_cents: number }>(
    `SELECT a.counterparty_name,a.description,i.due_date::text due_date,(i.amount_cents-i.settled_cents)::int open_cents
     FROM financial_installments i JOIN financial_accounts a ON a.id=i.account_id
     WHERE i.store_id=$1 AND a.type='PAYABLE' AND a.status<>'CANCELED' AND i.status IN ('OPEN','PARTIAL') AND i.due_date<=$2::date
     ORDER BY i.due_date,a.counterparty_name`, [store.id, date])).rows;
  const toLine = (row: typeof rows[number]): PayableLine => ({ counterparty: row.counterparty_name, description: row.description, dueDate: row.due_date, openCents: row.open_cents });
  const dueToday = rows.filter((row) => row.due_date === date).map(toLine);
  const overdue = rows.filter((row) => row.due_date < date).map(toLine);
  if (!dueToday.length && !overdue.length) return null;
  return payablesMessage(store.name, date, dueToday, overdue, systemLink({ kind: "contas", due: overdue.length ? "OVERDUE" : "TODAY" }, store.id));
}

/** Vendas do dia na loja. Com `until`, é um resumo parcial (pedido antes do fim do dia). */
export async function salesSummaryNotice(db: Queryable, store: StoreRef, date: string, until?: Date) {
  const totals = (await db.query<{ count: number; total: number; discount: number; canceled: number }>(
    `SELECT count(*) FILTER (WHERE status='CONFIRMED')::int count,COALESCE(sum(total_cents) FILTER (WHERE status='CONFIRMED'),0)::int total,
       COALESCE(sum(discount_cents) FILTER (WHERE status='CONFIRMED'),0)::int discount,count(*) FILTER (WHERE status='CANCELED')::int canceled
     FROM sales WHERE store_id=$1 AND (created_at AT TIME ZONE '${TIME_ZONE}')::date=$2::date`, [store.id, date])).rows[0];
  const payments = (await db.query<{ method: string; cents: number }>(
    `SELECT pm.name method,sum(p.amount_applied_cents)::int cents FROM payments p JOIN sales s ON s.id=p.sale_id JOIN payment_methods pm ON pm.code=p.method_code
     WHERE s.store_id=$1 AND s.status='CONFIRMED' AND (s.created_at AT TIME ZONE '${TIME_ZONE}')::date=$2::date
     GROUP BY pm.name,pm.sort_order ORDER BY pm.sort_order,pm.name`, [store.id, date])).rows;
  return dailySummaryMessage({
    storeName: store.name, date, count: totals.count, totalCents: totals.total, discountCents: totals.discount, canceled: totals.canceled, payments,
    until: until ?? null, link: systemLink({ kind: "vendas" }, store.id),
  });
}
