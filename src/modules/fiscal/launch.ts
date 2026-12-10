import type { PoolClient } from "pg";
import { pool } from "@/db";
import { AppError } from "@/lib/errors";
import { createPayableFromFiscalInvoice } from "@/modules/finance/service";
import { enterStore } from "@/modules/stores/context";
import { normalizeDfeXml, type NormalizedDuplicate } from "./xml";

/* Lançamento da nota no contas a pagar. Ao importar a NF-e (XML ou SEFAZ) as duplicatas NÃO entram sozinhas: a nota fica "aguardando
 * confirmação" e alguém decide. Há fornecedores que mandam duas notas (a de venda e a de transporte) e as duas trazem duplicatas;
 * lançar tudo automaticamente deixaria no a pagar valores que não existem. */

export type PayableStatus = "NONE" | "PENDING" | "LAUNCHED" | "DISMISSED";
export type FiscalLaunchResult = { accountId: string | null; installments: number; totalCents: number };

const normalizeDocument = (value?: string | null) => value?.toUpperCase().replace(/[^A-Z0-9]/g, "") ?? "";

type LockedInvoice = {
  id: string; store_id: string; status: string; has_full_xml: boolean; payable_status: PayableStatus; access_key: string; number: string | null; series: string | null;
  issuer_name: string | null; issuer_cnpj_cpf: string | null; recipient_cnpj_cpf: string | null; issue_at: Date | null; company_cnpj: string; raw_xml: string | null;
};

/** Trava a nota e confere que ela pode ir para o contas a pagar: autorizada, com XML completo e emitida para a loja. */
async function lockLaunchInvoice(client: PoolClient, invoiceId: string): Promise<LockedInvoice> {
  const result = await client.query<LockedInvoice>(`SELECT f.id,f.store_id,f.status,f.has_full_xml,f.payable_status,f.access_key,f.number,f.series,f.issuer_name,f.issuer_cnpj_cpf,f.recipient_cnpj_cpf,f.issue_at,s.company_cnpj,d.raw_xml
    FROM fiscal_invoices f JOIN sefaz_sync_states s ON s.id=f.sync_state_id LEFT JOIN fiscal_dfe_documents d ON d.id=f.source_document_id
    WHERE f.id=$1 FOR UPDATE OF f`, [invoiceId]);
  const note = result.rows[0];
  if (!note) throw new AppError("Nota fiscal não encontrada.", 404);
  await enterStore(client, note.store_id);
  return note;
}

function assertLaunchable(note: LockedInvoice) {
  if (!note.has_full_xml) throw new AppError("Obtenha o XML completo antes de lançar a nota no contas a pagar.", 409, "FISCAL_LAUNCH_NO_XML");
  if (note.status !== "AUTHORIZED") throw new AppError("Somente uma NF-e autorizada pode ser lançada no contas a pagar.", 409, "FISCAL_LAUNCH_STATUS");
  const recipient = normalizeDocument(note.recipient_cnpj_cpf);
  if (!recipient || recipient !== normalizeDocument(note.company_cnpj)) throw new AppError("Somente notas de entrada emitidas para a loja vão para o contas a pagar.", 409, "FISCAL_LAUNCH_DIRECTION");
}

function duplicatesOf(note: LockedInvoice): { duplicates: NormalizedDuplicate[]; billingNumber?: string } {
  if (!note.raw_xml) return { duplicates: [] };
  const billing = normalizeDfeXml(note.raw_xml).billing;
  return { duplicates: billing?.duplicates ?? [], billingNumber: billing?.invoiceNumber };
}

/** Confirma o lançamento: cria a conta a pagar com as duplicatas do XML. Vale para nota aguardando ou que alguém decidiu não lançar. */
export async function confirmFiscalLaunch(invoiceId: string, actor: { id: string; name: string }): Promise<FiscalLaunchResult> {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) throw new AppError("Nota fiscal inválida.", 422);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const note = await lockLaunchInvoice(client, invoiceId);
    if (note.payable_status === "LAUNCHED") throw new AppError("Esta nota já foi lançada no contas a pagar.", 409, "FISCAL_LAUNCH_DONE");
    assertLaunchable(note);
    const { duplicates, billingNumber } = duplicatesOf(note);
    if (!duplicates.length) throw new AppError("Esta nota não traz duplicatas para lançar no contas a pagar.", 409, "FISCAL_LAUNCH_NO_DUPLICATES");
    const accountId = await createPayableFromFiscalInvoice(client, {
      fiscalInvoiceId: note.id, actorId: actor.id, accessKey: note.access_key, number: note.number ?? undefined, series: note.series ?? undefined,
      issuerName: note.issuer_name ?? undefined, issuerDocument: note.issuer_cnpj_cpf ?? undefined, issueAt: note.issue_at ?? undefined, billingNumber, duplicates,
    });
    const totalCents = duplicates.reduce((total, duplicate) => total + duplicate.amountCents, 0);
    await client.query("UPDATE fiscal_invoices SET payable_status='LAUNCHED',payable_decided_at=now(),payable_decided_by_id=$1,payable_decision_note=NULL,updated_at=now() WHERE id=$2", [actor.id, note.id]);
    await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,before,after) VALUES ($1,'FISCAL_LAUNCH_CONFIRM','fiscal_invoice',$2,$3,$4)",
      [actor.id, note.id, JSON.stringify({ payableStatus: note.payable_status }), JSON.stringify({ payableStatus: "LAUNCHED", accessKey: note.access_key, totalCents, installments: duplicates.length })]);
    await client.query("COMMIT");
    return { accountId, installments: duplicates.length, totalCents };
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

/** Marca que a nota não vai para o contas a pagar (por exemplo, a nota de transporte cujo valor já está na nota de venda). Pede o motivo. */
export async function dismissFiscalLaunch(invoiceId: string, reason: string, actor: { id: string; name: string }): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(invoiceId)) throw new AppError("Nota fiscal inválida.", 422);
  const note = reason.trim();
  if (note.length < 5) throw new AppError("Explique em poucas palavras por que a nota não será lançada (mínimo 5 letras).", 422, "FISCAL_LAUNCH_REASON");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const invoice = await lockLaunchInvoice(client, invoiceId);
    if (invoice.payable_status === "LAUNCHED") throw new AppError("Esta nota já está no contas a pagar. Cancele a conta no financeiro, se for o caso.", 409, "FISCAL_LAUNCH_DONE");
    if (invoice.payable_status !== "PENDING") throw new AppError("Esta nota não está aguardando confirmação do lançamento.", 409, "FISCAL_LAUNCH_NOT_PENDING");
    await client.query("UPDATE fiscal_invoices SET payable_status='DISMISSED',payable_decided_at=now(),payable_decided_by_id=$1,payable_decision_note=$2,updated_at=now() WHERE id=$3", [actor.id, note.slice(0, 300), invoice.id]);
    await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,before,after) VALUES ($1,'FISCAL_LAUNCH_DISMISS','fiscal_invoice',$2,$3,$4)",
      [actor.id, invoice.id, JSON.stringify({ payableStatus: invoice.payable_status }), JSON.stringify({ payableStatus: "DISMISSED", accessKey: invoice.access_key, reason: note.slice(0, 300) })]);
    await client.query("COMMIT");
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

/** Duplicatas que o XML traz, para a tela mostrar o que será lançado antes de confirmar. */
export async function previewFiscalDuplicates(invoiceId: string): Promise<{ duplicates: NormalizedDuplicate[]; billingNumber?: string }> {
  const result = await pool.query<{ raw_xml: string | null }>("SELECT d.raw_xml FROM fiscal_invoices f LEFT JOIN fiscal_dfe_documents d ON d.id=f.source_document_id WHERE f.id=$1", [invoiceId]);
  const xml = result.rows[0]?.raw_xml;
  if (!xml) return { duplicates: [] };
  const billing = normalizeDfeXml(xml).billing;
  return { duplicates: billing?.duplicates ?? [], billingNumber: billing?.invoiceNumber };
}
