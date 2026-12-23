import { pool } from "@/db";
import { runWithScope } from "@/db/scope";
import { AppError } from "@/lib/errors";
import { localParts, payablesNotice, salesSummaryNotice } from "@/modules/whatsapp/daily";
import { evolutionFromEnv, type ConnectionState } from "@/modules/whatsapp/evolution";
import { isNoticeKind, noticeLabel, type NoticeKind } from "@/modules/whatsapp/kinds";
import { normalizePhone } from "@/modules/whatsapp/phone";
import { confirmationMessage, testMessage } from "@/modules/whatsapp/render";

/* Contatos que recebem os avisos de um lojista (tela Configurações > Avisos no WhatsApp). Roda no escopo do lojista: o banco
 * (RLS) só mostra e só grava contatos e mensagens da conta de quem está logado. As mensagens entram na fila e o worker envia. */

export type ContactInput = { name: string; phone: string; events: string[]; storeIds: string[]; active?: boolean };
export type ContactRow = {
  id: string; name: string; phone: string; events: NoticeKind[]; store_ids: string[]; active: boolean;
  last_status: string | null; last_error: string | null; last_at: Date | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const audit = (userId: string, action: string, id: string, after: unknown) =>
  pool.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,after) VALUES ($1,$2,'whatsapp_contact',$3,$4)", [userId, action, id, JSON.stringify(after)]);

export async function listContacts() {
  return (await pool.query<ContactRow>(
    `SELECT c.id,c.name,c.phone,c.events,c.store_ids,c.active,m.status last_status,m.error last_error,m.created_at last_at
     FROM whatsapp_contacts c
     LEFT JOIN LATERAL (SELECT status,error,created_at FROM whatsapp_messages WHERE contact_id=c.id ORDER BY created_at DESC LIMIT 1) m ON true
     ORDER BY c.active DESC,c.name`)).rows;
}

export async function recentMessages(limit = 30) {
  return (await pool.query<{ id: string; kind: string; status: string; error: string | null; created_at: Date; sent_at: Date | null; contact_name: string | null; phone: string; store_name: string | null }>(
    `SELECT m.id,m.kind,m.status,m.error,m.created_at,m.sent_at,c.name contact_name,m.phone,s.name store_name
     FROM whatsapp_messages m LEFT JOIN whatsapp_contacts c ON c.id=m.contact_id LEFT JOIN stores s ON s.id=m.store_id
     ORDER BY m.created_at DESC LIMIT $1`, [limit])).rows;
}

async function accountStores() {
  return (await pool.query<{ id: string; name: string }>("SELECT id,name FROM stores WHERE active ORDER BY name")).rows;
}

async function accountName() {
  return (await pool.query<{ name: string }>("SELECT name FROM accounts WHERE id=app_current_account()")).rows[0]?.name ?? "sua loja";
}

/** Confere no WhatsApp, quando o número da plataforma está conectado, e usa o número como o WhatsApp o conhece (o nono
 * dígito varia em números antigos). Desconectado, aceita como digitado: a confirmação sai quando ele voltar. */
async function verifiedPhone(phone: string) {
  const evolution = evolutionFromEnv();
  if (!evolution) return phone;
  let state: ConnectionState;
  try { state = await evolution.connectionState(); } catch { return phone; }
  if (state !== "open") return phone;
  let known: string | null;
  try { known = await evolution.whatsappNumber(phone); } catch { return phone; }
  if (!known) throw new AppError("Este número não tem WhatsApp. Confira o DDD e os dígitos.", 422, "WHATSAPP_NOT_FOUND");
  return known;
}

function validate(input: ContactInput, stores: { id: string }[]) {
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 120) throw new AppError("Informe o nome do contato (2 a 120 letras).", 422);
  const phone = normalizePhone(input.phone);
  if (!phone) throw new AppError("Telefone inválido. Use DDD e número, como (11) 98765-4321.", 422);
  const events = [...new Set(input.events)].filter(isNoticeKind);
  if (events.length !== new Set(input.events).size) throw new AppError("Aviso desconhecido.", 422);
  const known = new Set(stores.map((store) => store.id));
  const storeIds = [...new Set(input.storeIds.filter((id) => UUID.test(id)))];
  if (storeIds.some((id) => !known.has(id))) throw new AppError("Loja inválida.", 422);
  // Todas as lojas marcadas = "todas" (inclusive as que o lojista abrir depois).
  return { name, phone, events, storeIds: storeIds.length === known.size ? [] : storeIds };
}

async function queueConfirmation(contactId: string, contact: { name: string; phone: string; events: NoticeKind[]; storeIds: string[] }, stores: { id: string; name: string }[]) {
  const storeNames = contact.storeIds.length ? stores.filter((store) => contact.storeIds.includes(store.id)).map((store) => store.name) : [];
  await pool.query("INSERT INTO whatsapp_messages (contact_id,phone,kind,body) VALUES ($1,$2,'CONFIRMATION',$3)",
    [contactId, contact.phone, confirmationMessage(contact.name, await accountName(), contact.events.map(noticeLabel), storeNames)]);
}

function duplicate(error: unknown): never {
  if ((error as { code?: string }).code === "23505") throw new AppError("Este número já está cadastrado.", 409, "WHATSAPP_DUPLICATE");
  throw error;
}

export async function createContact(input: ContactInput, userId: string) {
  const stores = await accountStores();
  const data = validate(input, stores);
  data.phone = await verifiedPhone(data.phone);
  const id = (await pool.query<{ id: string }>(
    "INSERT INTO whatsapp_contacts (name,phone,events,store_ids,created_by_id) VALUES ($1,$2,$3,$4,$5) RETURNING id",
    [data.name, data.phone, data.events, data.storeIds, userId]).catch(duplicate)).rows[0].id;
  await audit(userId, "WHATSAPP_CONTACT_CREATE", id, data);
  await queueConfirmation(id, data, stores);
  return id;
}

export async function updateContact(id: string, input: ContactInput, userId: string) {
  if (!UUID.test(id)) throw new AppError("Contato não encontrado.", 404);
  const stores = await accountStores();
  const data = validate(input, stores);
  const current = (await pool.query<{ phone: string }>("SELECT phone FROM whatsapp_contacts WHERE id=$1", [id])).rows[0];
  if (!current) throw new AppError("Contato não encontrado.", 404);
  if (data.phone !== current.phone) data.phone = await verifiedPhone(data.phone);
  await pool.query("UPDATE whatsapp_contacts SET name=$2,phone=$3,events=$4,store_ids=$5,updated_at=now() WHERE id=$1",
    [id, data.name, data.phone, data.events, data.storeIds]).catch(duplicate);
  await audit(userId, "WHATSAPP_CONTACT_UPDATE", id, data);
  // Número novo recebe a confirmação de novo; só mudar os avisos não manda nada.
  if (data.phone !== current.phone) await queueConfirmation(id, data, stores);
}

export async function setContactActive(id: string, active: boolean, userId: string) {
  if (!UUID.test(id)) throw new AppError("Contato não encontrado.", 404);
  const result = await pool.query("UPDATE whatsapp_contacts SET active=$2,updated_at=now() WHERE id=$1", [id, active]);
  if (!result.rowCount) throw new AppError("Contato não encontrado.", 404);
  await audit(userId, active ? "WHATSAPP_CONTACT_ENABLE" : "WHATSAPP_CONTACT_DISABLE", id, {});
}

export async function deleteContact(id: string, userId: string) {
  if (!UUID.test(id)) throw new AppError("Contato não encontrado.", 404);
  // Mensagens ainda na fila não saem mais para quem foi excluído.
  await pool.query("UPDATE whatsapp_messages SET status='EXPIRED',error='Contato excluído.' WHERE contact_id=$1 AND status='PENDING'", [id]);
  const result = await pool.query<{ name: string; phone: string }>("DELETE FROM whatsapp_contacts WHERE id=$1 RETURNING name,phone", [id]);
  if (!result.rowCount) throw new AppError("Contato não encontrado.", 404);
  await audit(userId, "WHATSAPP_CONTACT_DELETE", id, result.rows[0]);
}

export async function queueTest(id: string, userId: string) {
  if (!UUID.test(id)) throw new AppError("Contato não encontrado.", 404);
  const contact = (await pool.query<{ name: string; phone: string; active: boolean }>("SELECT name,phone,active FROM whatsapp_contacts WHERE id=$1", [id])).rows[0];
  if (!contact) throw new AppError("Contato não encontrado.", 404);
  await pool.query("INSERT INTO whatsapp_messages (contact_id,phone,kind,body) VALUES ($1,$2,'TEST',$3)", [id, contact.phone, testMessage(contact.name, await accountName())]);
  await audit(userId, "WHATSAPP_CONTACT_TEST", id, {});
}

/** Situação do número da plataforma, para o lojista saber se os avisos estão saindo. */
export async function platformConnection(): Promise<ConnectionState | "disabled" | "error"> {
  const evolution = evolutionFromEnv();
  if (!evolution) return "disabled";
  try { return await evolution.connectionState(); } catch { return "error"; }
}

export type SendNowKind = "PAYABLES_DUE" | "DAILY_SUMMARY";
type Requester = { id: string; accountId: string | null; stores: { id: string; name: string }[] };

/** Botão "Enviar agora": contas a pagar (vencem hoje e atrasadas) ou vendas de hoje até agora, para os contatos que recebem
 * esse aviso, nas lojas de cada contato que quem clicou pode ver. Clicar de novo em menos de 5 minutos não duplica. */
export async function sendNow(kind: SendNowKind, user: Requester) {
  if (!user.accountId) throw new AppError("Entre com um usuário do lojista.", 403);
  const accountId = user.accountId;
  const contacts = (await pool.query<{ id: string; phone: string; store_ids: string[] }>(
    "SELECT id,phone,store_ids FROM whatsapp_contacts WHERE active AND $1=ANY(events) ORDER BY name", [kind])).rows;
  if (!contacts.length) throw new AppError(`Nenhum contato ativo recebe "${noticeLabel(kind)}". Marque esse aviso em um contato primeiro.`, 422, "WHATSAPP_NO_CONTACT");
  const now = new Date();
  const { date } = localParts(now);
  const bucket = Math.floor(now.getTime() / 300_000);
  const bodies = new Map<string, string | null>();
  const nothing = new Set<string>();
  let queued = 0, repeated = 0;
  for (const contact of contacts) {
    for (const store of user.stores.filter((item) => contact.store_ids.length === 0 || contact.store_ids.includes(item.id))) {
      const inStore = <T>(run: () => Promise<T>) => runWithScope({ accountId, storeId: store.id, storeIds: [store.id] }, run);
      if (!bodies.has(store.id)) bodies.set(store.id, await inStore(() => kind === "PAYABLES_DUE" ? payablesNotice(pool, store, date) : salesSummaryNotice(pool, store, date, now)));
      const body = bodies.get(store.id);
      if (!body) { nothing.add(store.name); continue; }
      const result = await inStore(() => pool.query(
        "INSERT INTO whatsapp_messages (store_id,contact_id,phone,kind,body,dedupe_key) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (dedupe_key) DO NOTHING",
        [store.id, contact.id, contact.phone, kind, body, `NOW:${kind}:${bucket}:${contact.id}:${store.id}`]));
      if (result.rowCount) queued++; else repeated++;
    }
  }
  await pool.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,after) VALUES ($1,'WHATSAPP_SEND_NOW','whatsapp_notice',$2,$3)",
    [user.id, kind, JSON.stringify({ queued, repeated, nothing: [...nothing] })]);
  return { queued, repeated, nothing: [...nothing] };
}

/** Põe de volta na fila, para sair já no próximo ciclo do worker (até 10 s), as mensagens que falharam, expiraram ou estão esperando a próxima tentativa.
 * Sem `id`, reenvia todas as que falharam ou expiraram nos últimos 7 dias. Só de contato que ainda existe e está com os avisos ligados. */
export async function resendMessages(userId: string, id?: string) {
  if (id !== undefined && !UUID.test(id)) throw new AppError("Mensagem não encontrada.", 404);
  const result = await pool.query<{ id: string }>(
    `UPDATE whatsapp_messages m SET status='PENDING',attempts=0,error=NULL,next_attempt_at=now(),created_at=now()
     FROM whatsapp_contacts c
     WHERE c.id=m.contact_id AND c.active AND m.status IN ('FAILED','EXPIRED','PENDING')
       AND ($1::uuid IS NULL OR m.id=$1::uuid)
       AND ($1::uuid IS NOT NULL OR (m.status<>'PENDING' AND m.created_at>now()-interval '7 days'))
     RETURNING m.id`, [id ?? null]);
  if (id && !result.rowCount) {
    const exists = (await pool.query<{ status: string }>("SELECT status FROM whatsapp_messages WHERE id=$1", [id])).rows[0];
    if (!exists) throw new AppError("Mensagem não encontrada.", 404);
    throw new AppError(exists.status === "SENT" ? "Esta mensagem já foi enviada." : "O contato desta mensagem foi excluído ou está com os avisos pausados.", 409, "WHATSAPP_RESEND_REFUSED");
  }
  if (result.rowCount) await pool.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,after) VALUES ($1,'WHATSAPP_RESEND','whatsapp_message',$2,$3)", [userId, id ?? "todas", JSON.stringify({ count: result.rowCount })]);
  return result.rowCount ?? 0;
}

/** Quantas mensagens o botão "Reenviar as que falharam" refaria. */
export async function resendableCount() {
  return (await pool.query<{ total: number }>(
    `SELECT count(*)::int total FROM whatsapp_messages m JOIN whatsapp_contacts c ON c.id=m.contact_id AND c.active
     WHERE m.status IN ('FAILED','EXPIRED') AND m.created_at>now()-interval '7 days'`)).rows[0].total;
}
