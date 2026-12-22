import { pool } from "@/db";
import { asPlatform } from "@/modules/platform/service";
import { evolutionConfig, evolutionFromEnv, type ConnectionState } from "@/modules/whatsapp/evolution";

/* Painel do sistema > WhatsApp: o número da plataforma (conexão pela Evolution API) e a fila de todos os lojistas. O painel
 * vê só o tipo, o lojista e a situação de cada mensagem, não o texto (vendas e valores são do lojista). */

export type ConnectionView = { configured: boolean; instance: string | null; state: ConnectionState | "error"; number: string | null; error?: string };

export async function connectionView(): Promise<ConnectionView> {
  const config = evolutionConfig();
  const evolution = evolutionFromEnv();
  if (!config || !evolution) return { configured: false, instance: null, state: "close", number: null };
  try {
    const state = await evolution.connectionState();
    const number = state === "open" ? await evolution.connectedNumber().catch(() => null) : null;
    return { configured: true, instance: config.instance, state, number };
  } catch (error) {
    return { configured: true, instance: config.instance, state: "error", number: null, error: (error as Error).message };
  }
}

export async function queueOverview() {
  return asPlatform(async () => {
    const counts = (await pool.query<{ status: string; total: number }>(
      "SELECT status,count(*)::int total FROM whatsapp_messages WHERE status='PENDING' OR created_at>now()-interval '24 hours' GROUP BY status")).rows;
    const recent = (await pool.query<{ id: string; kind: string; status: string; error: string | null; attempts: number; created_at: Date; sent_at: Date | null; account_name: string }>(
      `SELECT m.id,m.kind,m.status,m.error,m.attempts,m.created_at,m.sent_at,a.name account_name
       FROM whatsapp_messages m JOIN accounts a ON a.id=m.account_id ORDER BY m.created_at DESC LIMIT 40`)).rows;
    const contacts = (await pool.query<{ total: number; accounts: number }>(
      "SELECT count(*)::int total,count(DISTINCT account_id)::int accounts FROM whatsapp_contacts WHERE active")).rows[0];
    return { counts: Object.fromEntries(counts.map((row) => [row.status, row.total])) as Record<string, number>, recent, contacts };
  });
}
