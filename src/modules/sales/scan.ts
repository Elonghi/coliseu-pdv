import { pool } from "@/db";
import { AppError } from "@/lib/errors";
import { parseScan, type ScanComanda, type ScanComandaItem, type ScanProduct, type ScanResult } from "@/lib/scan";
import { getSessionDetail, openSessionOf } from "@/modules/comandas/service";
import { parseComandaToken, verifyComandaToken } from "@/modules/comandas/token";
import { productOfActiveStoreSql, stockQuantitySql } from "@/modules/stock/ledger";

/* O que o caixa leu com a pistola: um produto (pelo código de barras ou SKU exatos) ou uma comanda (pelo código do cartão ou pelo QR).
 * Tudo dentro do lojista e da loja ativa, com o filtro repetido na consulta para valer também numa conexão sem RLS. */

/** O produto da loja ativa com esse código de barras ou SKU exatos (sem tratar estoque nem situação: quem chama decide). */
export async function lookupProduct(code: string) {
  return (await pool.query<ScanProduct & { active: boolean }>(`SELECT p.id,p.sku,p.barcode,p.name,p.image_key AS "imageKey",p.sale_price_cents AS "salePriceCents",p.max_discount_bps AS "maxDiscountBps",
      ${stockQuantitySql("p")} AS "stockQuantity",u.code AS "unitCode",p.active
    FROM products p JOIN units u ON u.id=p.unit_id
    WHERE p.account_id=app_current_account() AND ${productOfActiveStoreSql("p")} AND (p.barcode=$1 OR upper(p.sku)=upper($1))
    ORDER BY (p.barcode IS NOT DISTINCT FROM $1) DESC,p.active DESC,p.store_id NULLS LAST LIMIT 1`, [code])).rows[0];
}

async function findProduct(code: string): Promise<ScanResult> {
  const product = await lookupProduct(code);
  if (!product) return { type: "not-found", message: `Código ${code} não está vinculado a nenhum produto.` };
  const { active, ...found } = product;
  if (!active) return { type: "problem", message: `${found.name} está inativo e não pode ser vendido.` };
  if (found.stockQuantity <= 0) return { type: "problem", message: `${found.name} está sem estoque nesta loja.` };
  return { type: "product", product: found };
}

type ComandaRecord = { id: string; number: number; active: boolean; token_version: number };
const comandaBy = async (column: "id" | "number", value: string | number) =>
  (await pool.query<ComandaRecord>(`SELECT id,number,active,token_version FROM comandas WHERE ${column}=$1 AND store_id=app_current_store()`, [value])).rows[0];

async function describeComanda(comanda: ComandaRecord): Promise<ScanResult> {
  const sessionId = await openSessionOf(comanda.id);
  const detail = sessionId ? await getSessionDetail(sessionId) : null;
  const base = { comandaId: comanda.id, number: comanda.number, active: comanda.active };
  if (!detail || detail.status !== "OPEN") return { type: "comanda", comanda: { ...base, session: null } };
  // Uma linha por produto e preço: o mesmo item pedido duas vezes aparece somado.
  const lines = new Map<string, ScanComandaItem>();
  for (const item of detail.orders.flatMap((order) => order.items)) {
    if (item.canceled_at) continue;
    const key = `${item.product_id}:${item.unit_price_cents}`;
    const line = lines.get(key);
    if (line) line.quantity += item.quantity;
    else lines.set(key, { productId: item.product_id, name: item.product_name, quantity: item.quantity, unitPriceCents: item.unit_price_cents });
  }
  return { type: "comanda", comanda: { ...base, session: {
    id: detail.id, playerName: detail.player_name, provisional: detail.provisional, openedAt: detail.opened_at.toISOString(),
    totalCents: detail.totalCents, pendingOrders: detail.newOrders,
    items: [...lines.values()].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
  } } };
}

/** A conta aberta de uma comanda, pelo id da abertura (depois de lançar itens nela). */
export async function describeSession(sessionId: string): Promise<ScanComanda> {
  const comanda = (await pool.query<ComandaRecord>(`SELECT c.id,c.number,c.active,c.token_version FROM comanda_sessions s JOIN comandas c ON c.id=s.comanda_id
    WHERE s.id=$1 AND s.store_id=app_current_store()`, [sessionId])).rows[0];
  const described = comanda ? await describeComanda(comanda) : null;
  if (described?.type !== "comanda") throw new AppError("Comanda não encontrada.", 404);
  return described.comanda;
}

export async function resolveScan(raw: string, options: { canViewComandas: boolean }): Promise<ScanResult> {
  const parsed = parseScan(raw);
  if (!parsed) return { type: "not-found", message: "Nenhum código lido." };
  if (parsed.kind === "code") return findProduct(parsed.code);
  if (parsed.kind === "comanda-digits") {
    // Quatro dígitos ("0010") são o cartão da comanda 10, mas também podem ser um código curto de produto. A comanda vale primeiro, quando existe
    // nesta loja: o erro contrário lançaria um produto qualquer na venda sem ninguém perceber. Sem comanda com esse número, segue como produto.
    if (options.canViewComandas) {
      const comanda = await comandaBy("number", parsed.number);
      if (comanda) return describeComanda(comanda);
    }
    const product = await findProduct(parsed.code);
    if (product.type !== "not-found" || !options.canViewComandas) return product;
    return { type: "not-found", message: `Código ${parsed.code}: não existe a comanda ${parsed.number} nesta loja e nenhum produto tem esse código.` };
  }
  if (!options.canViewComandas) throw new AppError("Você não tem permissão para ver comandas.", 403, "FORBIDDEN");

  if (parsed.kind === "comanda-number") {
    const comanda = await comandaBy("number", parsed.number);
    return comanda ? describeComanda(comanda) : { type: "problem", message: `Não existe a comanda ${parsed.number} nesta loja.` };
  }
  const token = parseComandaToken(parsed.token);
  const comanda = token ? await comandaBy("id", token.comandaId) : undefined;
  if (!token || !comanda) return { type: "problem", message: "Esse QR Code não é de uma comanda desta loja." };
  // Assinatura diferente: o QR foi trocado (cartão perdido ou fotografado) ou o link foi alterado.
  if (!verifyComandaToken(token, comanda.token_version)) return { type: "problem", message: `Esse QR Code da comanda ${comanda.number} não vale mais. Use o cartão novo.` };
  return describeComanda(comanda);
}
