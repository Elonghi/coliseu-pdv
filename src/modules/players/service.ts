import type { PoolClient } from "pg";
import { z } from "zod";
import { pool } from "@/db";
import { AppError } from "@/lib/errors";

export type CreditMovementType = "MANUAL" | "SALE_CREDIT" | "FUTURE_CHARGE" | "FUTURE_PAYMENT" | "SALE_REVERSAL";

export const playerSchema = z.object({
  name: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(255).optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(1000).optional(),
});

export async function applyPlayerCreditMovement(client: PoolClient, input: {
  playerId: string; amountCents: number; type: CreditMovementType; userId: string;
  saleId?: number; financialAccountId?: string; notes: string; allowInactive?: boolean;
}) {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents === 0) throw new AppError("Movimentação de crédito inválida.");
  const player = await client.query<{ id: string; name: string; active: boolean; credit_balance_cents: number }>("SELECT id,name,active,credit_balance_cents FROM players WHERE id=$1 FOR UPDATE", [input.playerId]);
  if (!player.rows[0] || (!player.rows[0].active && !input.allowInactive)) throw new AppError("Jogador não encontrado ou inativo.", 422, "PLAYER_INVALID");
  const balance = player.rows[0].credit_balance_cents + input.amountCents;
  if (!Number.isSafeInteger(balance) || Math.abs(balance) > 2_147_483_647) throw new AppError("Saldo de crédito excede o limite permitido.");
  await client.query("UPDATE players SET credit_balance_cents=$1,updated_at=now() WHERE id=$2", [balance, input.playerId]);
  await client.query(`INSERT INTO player_credit_movements (player_id,type,amount_cents,balance_after_cents,sale_id,financial_account_id,user_id,notes)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [input.playerId, input.type, input.amountCents, balance, input.saleId ?? null, input.financialAccountId ?? null, input.userId, input.notes]);
  return { balance, playerName: player.rows[0].name };
}

export async function createPlayer(input: unknown, userId: string) {
  const parsed = playerSchema.parse(input);
  const result = await pool.query<{ id: string }>("INSERT INTO players (name,email,phone,notes) VALUES ($1,$2,$3,$4) RETURNING id", [parsed.name, parsed.email || null, parsed.phone || null, parsed.notes || null]);
  await pool.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,after) VALUES ($1,'PLAYER_CREATE','player',$2,$3)", [userId, result.rows[0].id, JSON.stringify(parsed)]);
  return result.rows[0].id;
}

export async function updatePlayer(id: string, input: unknown, active: boolean, userId: string) {
  const parsed = playerSchema.parse(input);
  const result = await pool.query("UPDATE players SET name=$1,email=$2,phone=$3,notes=$4,active=$5,updated_at=now() WHERE id=$6", [parsed.name, parsed.email || null, parsed.phone || null, parsed.notes || null, active, id]);
  if (!result.rowCount) throw new AppError("Jogador não encontrado.", 404);
  await pool.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,after) VALUES ($1,'PLAYER_UPDATE','player',$2,$3)", [userId, id, JSON.stringify({ ...parsed, active })]);
}

export async function adjustPlayerCredit(playerId: string, amountCents: number, reason: string, userId: string) {
  if (reason.trim().length < 3) throw new AppError("Informe o motivo do ajuste.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const movement = await applyPlayerCreditMovement(client, { playerId, amountCents, type: "MANUAL", userId, notes: reason.trim() });
    await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,after) VALUES ($1,'PLAYER_CREDIT_ADJUST','player',$2,$3)", [userId, playerId, JSON.stringify({ amountCents, reason, balance: movement.balance })]);
    await client.query("COMMIT");
    return movement;
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}

const REMOVED_PLAYER_NAME = "Cliente excluído";
const REMOVED_PLAYER_NOTE = "Reservado: guarda o histórico das comandas dos cadastros provisórios excluídos.";

/** Exclui um cadastro provisório (criado ao abrir uma comanda só com o nome). O histórico das comandas dele continua: as aberturas passam a
 * apontar para o cadastro reservado "Cliente excluído". Não exclui quem tem comanda aberta, saldo, crédito usado ou conta financeira. */
export async function deleteProvisionalPlayer(playerId: string, userId: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const player = (await client.query<{ id: string; name: string; phone: string | null; provisional: boolean; credit_balance_cents: number }>("SELECT id,name,phone,provisional,credit_balance_cents FROM players WHERE id=$1 FOR UPDATE", [playerId])).rows[0];
    if (!player) throw new AppError("Jogador não encontrado.", 404);
    if (!player.provisional) throw new AppError("Só dá para excluir cadastro provisório (criado pela comanda). Jogador completo pode ser inativado.", 409, "PLAYER_NOT_PROVISIONAL");
    if (player.credit_balance_cents !== 0) throw new AppError("Este cadastro tem saldo de crédito ou dívida e não pode ser excluído.", 409, "PLAYER_HAS_BALANCE");
    const open = await client.query("SELECT 1 FROM comanda_sessions WHERE player_id=$1 AND status='OPEN' LIMIT 1", [playerId]);
    if (open.rowCount) throw new AppError("Este cliente está com uma comanda aberta. Cobre ou cancele a comanda antes de excluir.", 409, "PLAYER_OPEN_COMANDA");
    const used = await client.query(`SELECT 1 FROM payments WHERE player_id=$1 UNION ALL SELECT 1 FROM player_credit_movements WHERE player_id=$1 UNION ALL SELECT 1 FROM financial_accounts WHERE player_id=$1 LIMIT 1`, [playerId]);
    if (used.rowCount) throw new AppError("Este cadastro já tem crédito, pagamento futuro ou conta financeira e não pode ser excluído.", 409, "PLAYER_HAS_FINANCE");
    let placeholder = (await client.query<{ id: string }>("SELECT id FROM players WHERE name=$1 AND notes=$2 AND store_id IS NULL AND NOT provisional AND NOT active LIMIT 1", [REMOVED_PLAYER_NAME, REMOVED_PLAYER_NOTE])).rows[0]?.id;
    if (!placeholder) placeholder = (await client.query<{ id: string }>("INSERT INTO players (name,notes,active,provisional) VALUES ($1,$2,false,false) RETURNING id", [REMOVED_PLAYER_NAME, REMOVED_PLAYER_NOTE])).rows[0].id;
    const moved = await client.query("UPDATE comanda_sessions SET player_id=$1,updated_at=now() WHERE player_id=$2", [placeholder, playerId]);
    await client.query("DELETE FROM players WHERE id=$1", [playerId]);
    await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,before,after) VALUES ($1,'PLAYER_DELETE','player',$2,$3,$4)", [userId, playerId, JSON.stringify({ name: player.name, phone: player.phone, provisional: true }), JSON.stringify({ comandaSessionsMoved: moved.rowCount })]);
    await client.query("COMMIT");
    return { name: player.name, sessions: moved.rowCount ?? 0 };
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
