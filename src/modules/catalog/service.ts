import type { PoolClient } from "pg";
import { pool } from "@/db";
import { AppError } from "@/lib/errors";
import { barcodeProblem, normalizeBarcode } from "@/lib/scan";
import { requireActiveStore } from "@/modules/stock/ledger";

export type ProductInput = { sku: string; barcode?: string | null; name: string; description?: string | null; categoryId: string; unitId: string; costCents: number; salePriceCents: number; maxDiscountBps: number; minimumStock: number; canSplitIntoBoosters?: boolean; isLooseBooster?: boolean; tcgGame?:string|null;tcgSetName?:string|null;tcgCollectorNumber?:string|null;tcgLanguage?:string|null;tcgRarity?:string|null;tcgCondition?:string|null; active?: boolean };

function validateProduct(input: ProductInput) {
  if (!input.sku.trim() || !input.name.trim()) throw new AppError("SKU e nome são obrigatórios.", 422);
  for (const value of [input.costCents, input.salePriceCents, input.maxDiscountBps, input.minimumStock]) if (!Number.isInteger(value) || value < 0) throw new AppError("Valores do produto são inválidos.", 422);
  if (input.maxDiscountBps > 10_000) throw new AppError("Desconto máximo inválido.", 422);
  if (input.isLooseBooster && input.canSplitIntoBoosters) throw new AppError("Um booster avulso não pode ser habilitado para abertura.", 422);
}

type Queryable = Pick<PoolClient, "query">;
type BarcodeTarget = { id: string | null; accountId: string | null; storeId: string | null };

/* O código de barras é único no catálogo que a loja enxerga: os produtos dela e os compartilhados (um produto compartilhado não pode
 * repetir o código de loja nenhuma). O banco garante isso por índice e gatilho; aqui a recusa vem antes, dizendo em qual produto está. */
async function assertBarcodeFree(db: Queryable, code: string, target: BarcodeTarget) {
  const problem = barcodeProblem(code);
  if (problem) throw new AppError(problem, 422, "INVALID_BARCODE");
  const owner = (await db.query<{ name: string; sku: string; active: boolean }>(
    `SELECT name,sku,active FROM products WHERE barcode=$1 AND account_id=$2 AND id IS DISTINCT FROM $3::uuid AND ($4::uuid IS NULL OR store_id IS NULL OR store_id=$4::uuid) LIMIT 1`,
    [code, target.accountId, target.id, target.storeId])).rows[0];
  if (owner) throw new AppError(`O código ${code} já está no produto “${owner.name}” (SKU ${owner.sku}${owner.active ? "" : ", inativo"}).`, 409, "BARCODE_IN_USE");
}

/** Onde um produto novo vai nascer: a loja ativa. */
async function newProductTarget(db: Queryable): Promise<BarcodeTarget> {
  const row = (await db.query<{ account_id: string | null; store_id: string | null }>("SELECT app_current_account() account_id,app_current_store() store_id")).rows[0];
  return { id: null, accountId: row.account_id, storeId: row.store_id };
}

const duplicate = (error: unknown) => typeof error === "object" && error !== null && "code" in error && error.code === "23505";

/** Confere um código antes de o produto existir (cadastro novo). Devolve o código como será gravado. */
export async function checkNewBarcode(raw: string) {
  const code = normalizeBarcode(raw);
  if (!code) throw new AppError("Leia ou digite o código de barras.", 422, "INVALID_BARCODE");
  await requireActiveStore(pool, "cadastrar o produto");
  await assertBarcodeFree(pool, code, await newProductTarget(pool));
  return code;
}

/** Vincula (ou, com `null`, desvincula) o código de barras de um produto já cadastrado. */
export async function setProductBarcode(id: string, raw: string | null, userId: string) {
  const code = normalizeBarcode(raw);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const before = (await client.query<{ name: string; barcode: string | null; account_id: string; store_id: string | null }>("SELECT name,barcode,account_id,store_id FROM products WHERE id=$1 FOR UPDATE", [id])).rows[0];
    if (!before) throw new AppError("Produto não encontrado.", 404);
    if (code !== before.barcode) {
      if (code) await assertBarcodeFree(client, code, { id, accountId: before.account_id, storeId: before.store_id });
      await client.query("UPDATE products SET barcode=$1,updated_at=now() WHERE id=$2", [code, id]);
      await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,before,after) VALUES ($1,$2,'product',$3,$4,$5)",
        [userId, code ? "BARCODE_LINK" : "BARCODE_UNLINK", id, JSON.stringify({ barcode: before.barcode }), JSON.stringify({ barcode: code })]);
    }
    await client.query("COMMIT");
    return { barcode: code, name: before.name };
  } catch (error) {
    await client.query("ROLLBACK");
    if (duplicate(error)) throw new AppError("Esse código de barras já está em outro produto.", 409, "BARCODE_IN_USE");
    throw error;
  } finally { client.release(); }
}

export async function createProduct(input: ProductInput, initialStock: number, userId: string, imageKey?: string | null) {
  validateProduct(input);
  if (!Number.isInteger(initialStock) || initialStock < 0) throw new AppError("Estoque inicial inválido.", 422);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // O produto nasce na loja ativa: sem escolher uma loja (visão de todas as lojas) não há de quem ele seja.
    await requireActiveStore(client, "cadastrar o produto");
    const barcode = normalizeBarcode(input.barcode);
    if (barcode) await assertBarcodeFree(client, barcode, await newProductTarget(client));
    const result = await client.query<{ id: string }>(`INSERT INTO products (sku,barcode,name,description,image_key,category_id,unit_id,cost_cents,sale_price_cents,max_discount_bps,stock_quantity,minimum_stock,can_split_into_boosters,is_loose_booster,tcg_game,tcg_set_name,tcg_collector_number,tcg_language,tcg_rarity,tcg_condition,active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`, [input.sku.trim().toUpperCase(), barcode, input.name.trim(), input.description?.trim() || null, imageKey ?? null, input.categoryId, input.unitId, input.costCents, input.salePriceCents, input.maxDiscountBps, initialStock, input.minimumStock, input.canSplitIntoBoosters ?? false, input.isLooseBooster ?? false,input.tcgGame?.trim()||null,input.tcgSetName?.trim()||null,input.tcgCollectorNumber?.trim()||null,input.tcgLanguage?.trim()||null,input.tcgRarity?.trim()||null,input.tcgCondition?.trim()||null, input.active ?? true]);
    const id = result.rows[0].id;
    if (initialStock > 0) await client.query("INSERT INTO stock_movements (product_id,type,quantity_delta,previous_quantity,new_quantity,user_id,notes) VALUES ($1,'INITIAL',$2,0,$2,$3,'Estoque inicial')", [id, initialStock, userId]);
    await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,after) VALUES ($1,'PRODUCT_CREATE','product',$2,$3)", [userId, id, JSON.stringify(input)]);
    await client.query("COMMIT"); return id;
  } catch (error: unknown) {
    await client.query("ROLLBACK");
    if (duplicate(error)) throw new AppError("SKU ou código de barras já cadastrado.", 409, "DUPLICATE");
    throw error;
  } finally { client.release(); }
}

export async function updateProduct(id: string, input: ProductInput, userId: string, imageKey?: string | null) {
  validateProduct(input);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const before = await client.query("SELECT * FROM products WHERE id=$1 FOR UPDATE", [id]);
    if (!before.rows[0]) throw new AppError("Produto não encontrado.", 404);
    const barcode = normalizeBarcode(input.barcode);
    // Só confere o código que está mudando: um código antigo fora do padrão não impede salvar o resto do produto.
    if (barcode && barcode !== before.rows[0].barcode) await assertBarcodeFree(client, barcode, { id, accountId: before.rows[0].account_id, storeId: before.rows[0].store_id });
    await client.query(`UPDATE products SET sku=$1,barcode=$2,name=$3,description=$4,category_id=$5,unit_id=$6,cost_cents=$7,sale_price_cents=$8,max_discount_bps=$9,minimum_stock=$10,can_split_into_boosters=$11,is_loose_booster=$12,tcg_game=$13,tcg_set_name=$14,tcg_collector_number=$15,tcg_language=$16,tcg_rarity=$17,tcg_condition=$18,active=$19,image_key=COALESCE($20,image_key),updated_at=now() WHERE id=$21`, [input.sku.trim().toUpperCase(), barcode, input.name.trim(), input.description?.trim() || null, input.categoryId, input.unitId, input.costCents, input.salePriceCents, input.maxDiscountBps, input.minimumStock, input.canSplitIntoBoosters ?? false, input.isLooseBooster ?? false,input.tcgGame?.trim()||null,input.tcgSetName?.trim()||null,input.tcgCollectorNumber?.trim()||null,input.tcgLanguage?.trim()||null,input.tcgRarity?.trim()||null,input.tcgCondition?.trim()||null, input.active ?? true, imageKey ?? null, id]);
    await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,before,after) VALUES ($1,'PRODUCT_UPDATE','product',$2,$3,$4)", [userId, id, JSON.stringify(before.rows[0]), JSON.stringify(input)]);
    await client.query("COMMIT");
  } catch (error: unknown) {
    await client.query("ROLLBACK");
    if (duplicate(error)) throw new AppError("SKU ou código de barras já cadastrado.", 409);
    throw error;
  } finally { client.release(); }
}

/** Define o mesmo preço de venda (e, se quiser, ativa ou inativa) para vários produtos de uma vez. Cada produto alterado vai para a auditoria com o antes e o depois. */
export async function bulkUpdateProducts(ids: string[], change: { salePriceCents?: number; active?: boolean }, userId: string) {
  const unique = [...new Set(ids)];
  if (!unique.length) throw new AppError("Selecione pelo menos um produto.", 422);
  if (unique.length > 300) throw new AppError("Selecione no máximo 300 produtos por vez.", 422);
  if (change.salePriceCents === undefined && change.active === undefined) throw new AppError("Informe o preço de venda ou a situação para aplicar.", 422);
  if (change.salePriceCents !== undefined && (!Number.isSafeInteger(change.salePriceCents) || change.salePriceCents < 0 || change.salePriceCents > 2_147_483_647)) throw new AppError("Preço de venda inválido.", 422);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const rows = await client.query<{ id: string; name: string; sale_price_cents: number; active: boolean }>("SELECT id,name,sale_price_cents,active FROM products WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE", [unique]);
    if (rows.rowCount !== unique.length) throw new AppError("Um ou mais produtos não foram encontrados.", 404);
    let changed = 0;
    for (const row of rows.rows) {
      const price = change.salePriceCents ?? row.sale_price_cents;
      const active = change.active ?? row.active;
      if (active && price <= 0) throw new AppError(`Informe o preço de venda de "${row.name}" para deixá-lo ativo.`, 422);
      if (price === row.sale_price_cents && active === row.active) continue;
      await client.query("UPDATE products SET sale_price_cents=$1,active=$2,updated_at=now() WHERE id=$3", [price, active, row.id]);
      await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,before,after) VALUES ($1,'PRODUCT_BULK_UPDATE','product',$2,$3,$4)", [userId, row.id, JSON.stringify({ salePriceCents: row.sale_price_cents, active: row.active }), JSON.stringify({ salePriceCents: price, active, selected: unique.length })]);
      changed++;
    }
    await client.query("COMMIT");
    return { selected: unique.length, changed };
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
