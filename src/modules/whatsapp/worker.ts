import type { Pool, PoolClient } from "pg";
import { EvolutionError, type EvolutionClient } from "@/modules/whatsapp/evolution";
import { dailyHours, type NoticeKind } from "@/modules/whatsapp/kinds";
import {
  dailySummaryMessage, lowStockMessage, newInvoicesMessage, outOfStockMessage, payablesMessage, saleMessage,
  type InvoiceNotice, type PayableLine, type StockLine,
} from "@/modules/whatsapp/render";

/* Trabalho do worker de avisos (src/scripts/whatsapp-worker.ts). Roda com o dono do banco, fora do escopo de lojista: lê os
 * fatos de todas as lojas e monta as mensagens de cada contato. As funções recebem o pool para os testes usarem o banco de teste.
 *
 *   processEvents   fatos (venda, estoque, nota) → mensagens. Fatos da mesma rodada e da mesma loja viram uma mensagem só
 *                   (os produtos que zeraram numa venda chegam juntos); cada venda é uma mensagem.
 *   runDailyJobs    contas a pagar (de manhã) e resumo do dia (à noite), uma vez por dia, no fuso de São Paulo.
 *   sendPending     envia a fila pela Evolution API, uma de cada vez, com pausa entre elas, e só com o número conectado.
 *   housekeeping    apaga fatos e mensagens antigos. */

const TIME_ZONE = "America/Sao_Paulo";
const MAX_ATTEMPTS = 5;
const RETRY_SECONDS = [60, 300, 900, 3_600];

type EventRow = { id: number; store_id: string; kind: NoticeKind; ref_id: string; payload: { quantity?: number; minimum?: number } | null; store_name: string; account_id: string };
type ContactRow = { id: string; account_id: string; phone: string; store_ids: string[]; events: string[] };
type Outgoing = { accountId: string; storeId: string | null; contactId: string; phone: string; kind: NoticeKind; body: string; dedupeKey?: string };

/** Data (AAAA-MM-DD) e hora no fuso de São Paulo. */
export function localParts(date: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

const wantsStore = (contact: ContactRow, storeId: string) => contact.store_ids.length === 0 || contact.store_ids.includes(storeId);

async function insertMessages(client: PoolClient, messages: Outgoing[]) {
  for (const message of messages) {
    await client.query(
      `INSERT INTO whatsapp_messages (account_id,store_id,contact_id,phone,kind,body,dedupe_key) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (dedupe_key) DO NOTHING`,
      [message.accountId, message.storeId, message.contactId, message.phone, message.kind, message.body, message.dedupeKey ?? null]);
  }
}

async function loadSale(client: PoolClient, saleId: number) {
  const sale = (await client.query<{ id: number; created_at: Date; total_cents: number; discount_cents: number; status: string; operator_name: string; comanda_number: number | null }>(
    `SELECT s.id,s.created_at,s.total_cents,s.discount_cents,s.status,u.name operator_name,
       (SELECT c.number FROM comanda_sessions cs JOIN comandas c ON c.id=cs.comanda_id WHERE cs.id=s.comanda_session_id) comanda_number
     FROM sales s JOIN users u ON u.id=s.operator_id WHERE s.id=$1`, [saleId])).rows[0];
  if (!sale || sale.status !== "CONFIRMED") return null;
  const payments = (await client.query<{ method: string; cents: number }>(
    `SELECT pm.name method,sum(p.amount_applied_cents)::int cents FROM payments p JOIN payment_methods pm ON pm.code=p.method_code
     WHERE p.sale_id=$1 GROUP BY pm.name,pm.sort_order ORDER BY pm.sort_order,pm.name`, [saleId])).rows;
  const items = (await client.query<{ name: string; quantity: number }>(
    "SELECT product_name name,sum(quantity)::int quantity FROM sale_items WHERE sale_id=$1 GROUP BY product_name ORDER BY product_name", [saleId])).rows;
  return { sale, payments, items };
}

/** Transforma os fatos pendentes em mensagens. Devolve quantos fatos foram tratados. */
export async function processEvents(db: Pool, limit = 200) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const events = (await client.query<EventRow>(
      `SELECT e.id,e.store_id,e.kind,e.ref_id,e.payload,s.name store_name,s.account_id
       FROM notification_events e JOIN stores s ON s.id=e.store_id
       WHERE e.processed_at IS NULL ORDER BY e.id LIMIT $1 FOR UPDATE OF e SKIP LOCKED`, [limit])).rows;
    if (!events.length) { await client.query("COMMIT"); return 0; }

    const contacts = (await client.query<ContactRow>(
      `SELECT c.id,c.account_id,c.phone,c.store_ids,c.events FROM whatsapp_contacts c JOIN accounts a ON a.id=c.account_id
       WHERE c.active AND a.active AND c.account_id=ANY($1::uuid[])`, [[...new Set(events.map((event) => event.account_id))]])).rows;
    const interested = (event: EventRow) => contacts.filter((contact) =>
      contact.account_id === event.account_id && contact.events.includes(event.kind) && wantsStore(contact, event.store_id));
    const messages: Outgoing[] = [];
    const push = (targets: ContactRow[], event: EventRow, body: string) => {
      for (const contact of targets) messages.push({ accountId: event.account_id, storeId: event.store_id, contactId: contact.id, phone: contact.phone, kind: event.kind, body });
    };

    for (const event of events.filter((item) => item.kind === "SALE")) {
      const targets = interested(event);
      if (!targets.length) continue;
      const loaded = await loadSale(client, Number(event.ref_id));
      if (!loaded) continue;
      push(targets, event, saleMessage({
        storeName: event.store_name, saleId: loaded.sale.id, createdAt: loaded.sale.created_at, operatorName: loaded.sale.operator_name,
        totalCents: loaded.sale.total_cents, discountCents: loaded.sale.discount_cents, comandaNumber: loaded.sale.comanda_number,
        payments: loaded.payments, items: loaded.items,
      }));
    }

    for (const kind of ["LOW_STOCK", "OUT_OF_STOCK", "NEW_INVOICE"] as const) {
      const byStore = new Map<string, EventRow[]>();
      for (const event of events.filter((item) => item.kind === kind)) byStore.set(event.store_id, [...(byStore.get(event.store_id) ?? []), event]);
      for (const group of byStore.values()) {
        const targets = interested(group[0]);
        if (!targets.length) continue;
        const ids = [...new Set(group.map((event) => event.ref_id))];
        let body: string | null = null;
        if (kind === "NEW_INVOICE") {
          const invoices = (await client.query<{ issuer_name: string | null; number: string | null; total_cents: string | number | null; issue_at: Date | null }>(
            "SELECT issuer_name,number,total_cents,issue_at FROM fiscal_invoices WHERE id=ANY($1::uuid[]) ORDER BY issue_at NULLS LAST", [ids])).rows;
          const notices: InvoiceNotice[] = invoices.map((row) => ({ issuerName: row.issuer_name, number: row.number, totalCents: row.total_cents === null ? null : Number(row.total_cents), issueAt: row.issue_at }));
          if (notices.length) body = newInvoicesMessage(group[0].store_name, notices);
        } else {
          const names = new Map((await client.query<{ id: string; name: string }>("SELECT id,name FROM products WHERE id=ANY($1::uuid[])", [ids])).rows.map((row) => [row.id, row.name]));
          // O fato mais recente de cada produto vale (o saldo pode ter caído duas vezes na mesma rodada).
          const latest = new Map<string, EventRow>();
          for (const event of group) latest.set(event.ref_id, event);
          const lines: StockLine[] = [...latest.values()].filter((event) => names.has(event.ref_id))
            .map((event) => ({ name: names.get(event.ref_id)!, quantity: event.payload?.quantity ?? 0, minimum: event.payload?.minimum ?? 0 }))
            .sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
          if (lines.length) body = kind === "LOW_STOCK" ? lowStockMessage(group[0].store_name, lines) : outOfStockMessage(group[0].store_name, lines);
        }
        if (body) push(targets, group[0], body);
      }
    }

    await insertMessages(client, messages);
    await client.query("UPDATE notification_events SET processed_at=now() WHERE id=ANY($1::bigint[])", [events.map((event) => event.id)]);
    await client.query("COMMIT");
    return events.length;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

type StoreRow = { id: string; name: string };
type DailyBuilder = (client: PoolClient, store: StoreRow, date: string) => Promise<string | null>;

const buildPayables: DailyBuilder = async (client, store, date) => {
  const rows = (await client.query<{ counterparty_name: string; description: string; due_date: string; open_cents: number }>(
    `SELECT a.counterparty_name,a.description,i.due_date::text due_date,(i.amount_cents-i.settled_cents)::int open_cents
     FROM financial_installments i JOIN financial_accounts a ON a.id=i.account_id
     WHERE i.store_id=$1 AND a.type='PAYABLE' AND a.status<>'CANCELED' AND i.status IN ('OPEN','PARTIAL') AND i.due_date<=$2::date
     ORDER BY i.due_date,a.counterparty_name`, [store.id, date])).rows;
  const toLine = (row: typeof rows[number]): PayableLine => ({ counterparty: row.counterparty_name, description: row.description, dueDate: row.due_date, openCents: row.open_cents });
  const dueToday = rows.filter((row) => row.due_date === date).map(toLine);
  const overdue = rows.filter((row) => row.due_date < date).map(toLine);
  return dueToday.length || overdue.length ? payablesMessage(store.name, date, dueToday, overdue) : null;
};

const buildSummary: DailyBuilder = async (client, store, date) => {
  const totals = (await client.query<{ count: number; total: number; discount: number; canceled: number }>(
    `SELECT count(*) FILTER (WHERE status='CONFIRMED')::int count,COALESCE(sum(total_cents) FILTER (WHERE status='CONFIRMED'),0)::int total,
       COALESCE(sum(discount_cents) FILTER (WHERE status='CONFIRMED'),0)::int discount,count(*) FILTER (WHERE status='CANCELED')::int canceled
     FROM sales WHERE store_id=$1 AND (created_at AT TIME ZONE '${TIME_ZONE}')::date=$2::date`, [store.id, date])).rows[0];
  const payments = (await client.query<{ method: string; cents: number }>(
    `SELECT pm.name method,sum(p.amount_applied_cents)::int cents FROM payments p JOIN sales s ON s.id=p.sale_id JOIN payment_methods pm ON pm.code=p.method_code
     WHERE s.store_id=$1 AND s.status='CONFIRMED' AND (s.created_at AT TIME ZONE '${TIME_ZONE}')::date=$2::date
     GROUP BY pm.name,pm.sort_order ORDER BY pm.sort_order,pm.name`, [store.id, date])).rows;
  return dailySummaryMessage({ storeName: store.name, date, count: totals.count, totalCents: totals.total, discountCents: totals.discount, canceled: totals.canceled, payments });
};

/** Monta um aviso diário para todos os contatos que o escolheram. A marca em notification_job_runs e as mensagens entram na
 * mesma transação: se cair no meio, nada fica marcado e a próxima rodada refaz. */
async function runJob(db: Pool, job: "PAYABLES_DUE" | "DAILY_SUMMARY", date: string, build: DailyBuilder) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const claimed = await client.query("INSERT INTO notification_job_runs (job,run_date) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING job", [job, date]);
    if (!claimed.rowCount) { await client.query("ROLLBACK"); return 0; }
    const contacts = (await client.query<ContactRow>(
      `SELECT c.id,c.account_id,c.phone,c.store_ids,c.events FROM whatsapp_contacts c JOIN accounts a ON a.id=c.account_id
       WHERE c.active AND a.active AND $1=ANY(c.events) ORDER BY c.account_id,c.name`, [job])).rows;
    const bodies = new Map<string, string | null>();
    const messages: Outgoing[] = [];
    for (const contact of contacts) {
      const stores = (await client.query<StoreRow>(
        "SELECT id,name FROM stores WHERE account_id=$1 AND active AND (cardinality($2::uuid[])=0 OR id=ANY($2::uuid[])) ORDER BY name",
        [contact.account_id, contact.store_ids])).rows;
      for (const store of stores) {
        if (!bodies.has(store.id)) bodies.set(store.id, await build(client, store, date));
        const body = bodies.get(store.id);
        if (body) messages.push({ accountId: contact.account_id, storeId: store.id, contactId: contact.id, phone: contact.phone, kind: job, body, dedupeKey: `${job}:${date}:${contact.id}:${store.id}` });
      }
    }
    await insertMessages(client, messages);
    await client.query("COMMIT");
    return messages.length;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Avisos diários. Se o worker estava parado na hora, sai assim que ele voltar (no mesmo dia). */
export async function runDailyJobs(db: Pool, now = new Date()) {
  const { date, hour } = localParts(now);
  const hours = dailyHours();
  let queued = 0;
  if (hour >= hours.payables) queued += await runJob(db, "PAYABLES_DUE", date, buildPayables);
  if (hour >= hours.summary) queued += await runJob(db, "DAILY_SUMMARY", date, buildSummary);
  return queued;
}

export type SendResult = { state: string; sent: number; failed: number; error?: string };

/** Envia a fila. Sem o número conectado, não tenta nada: as mensagens esperam (até 24 horas, depois expiram). */
export async function sendPending(db: Pool, evolution: EvolutionClient | null, options: { max?: number; pauseMs?: number } = {}): Promise<SendResult> {
  const { max = 20, pauseMs = 2_500 } = options;
  await db.query(`UPDATE whatsapp_messages SET status='EXPIRED',error=COALESCE(error,'Não saiu em 24 horas: o WhatsApp da plataforma estava desconectado.')
    WHERE status='PENDING' AND created_at<now()-interval '24 hours'`);
  if (!evolution) return { state: "disabled", sent: 0, failed: 0 };
  let state: string;
  try { state = await evolution.connectionState(); }
  catch (error) { return { state: "error", sent: 0, failed: 0, error: (error as Error).message }; }
  if (state !== "open") return { state, sent: 0, failed: 0 };

  let sent = 0, failed = 0;
  for (let index = 0; index < max; index++) {
    // A linha fica reservada por 10 minutos: se o worker cair no meio do envio, ela volta para a fila depois disso.
    const row = (await db.query<{ id: string; phone: string; body: string; attempts: number }>(
      `UPDATE whatsapp_messages SET attempts=attempts+1,next_attempt_at=now()+interval '10 minutes'
       WHERE id=(SELECT id FROM whatsapp_messages WHERE status='PENDING' AND next_attempt_at<=now() ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING id,phone,body,attempts`)).rows[0];
    if (!row) break;
    if (index > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs + Math.floor(Math.random() * pauseMs)));
    try {
      await evolution.sendText(row.phone, row.body);
      await db.query("UPDATE whatsapp_messages SET status='SENT',sent_at=now(),error=NULL WHERE id=$1", [row.id]);
      sent++;
    } catch (error) {
      const message = (error as Error).message.slice(0, 500);
      const giveUp = (error instanceof EvolutionError && error.permanent) || row.attempts >= MAX_ATTEMPTS;
      const delay = RETRY_SECONDS[Math.min(row.attempts - 1, RETRY_SECONDS.length - 1)];
      await db.query("UPDATE whatsapp_messages SET status=$2,error=$3,next_attempt_at=now()+make_interval(secs => $4) WHERE id=$1",
        [row.id, giveUp ? "FAILED" : "PENDING", message, delay]);
      if (giveUp) failed++;
      // Falha de conexão com a Evolution: para a rodada em vez de queimar tentativas das outras mensagens.
      if (error instanceof EvolutionError && error.status === 0) return { state, sent, failed, error: message };
    }
  }
  return { state, sent, failed };
}

/** Limpeza: fatos tratados há mais de 30 dias, mensagens com mais de 90 dias e marcas de avisos diários antigas. */
export async function housekeeping(db: Pool) {
  await db.query("DELETE FROM notification_events WHERE processed_at < now()-interval '30 days'");
  await db.query("DELETE FROM whatsapp_messages WHERE created_at < now()-interval '90 days' AND status<>'PENDING'");
  await db.query("DELETE FROM notification_job_runs WHERE run_date < current_date-30");
}
