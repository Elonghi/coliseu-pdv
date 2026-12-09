import { pool } from "@/db";
import { AppError } from "@/lib/errors";
import { barcodeVariants } from "@/lib/scan";
import { lookupProduct } from "@/modules/sales/scan";
import { productOfActiveStoreSql } from "@/modules/stock/ledger";

/* Tela de lançar item na comanda: a pessoa digitou ou leu com a pistola o código ou o nome e apertou Enter sem clicar no produto da lista.
 * Acha o produto pelo texto, só quando não há dúvida: código de barras ou SKU exatos (com as formas equivalentes do código), ou um nome
 * que só um produto da loja tem. Com mais de um (ou nenhum), diz o que fazer em vez de lançar um produto parecido. */

const escapeLike = (value: string) => value.replace(/[\\%_]/g, "\\$&");

export async function resolveTypedProduct(raw: string): Promise<string> {
  const text = raw.trim();
  if (!text) throw new AppError("Leia o código de barras ou busque o produto e escolha na lista.", 422, "PRODUCT_REQUIRED");

  for (const code of new Set([text, ...barcodeVariants(text)])) {
    const exact = await lookupProduct(code);
    if (!exact) continue;
    if (!exact.active) throw new AppError(`${exact.name} está inativo e não pode ser lançado.`, 409, "PRODUCT_UNAVAILABLE");
    return exact.id;
  }

  const byName = (await pool.query<{ id: string; name: string }>(`SELECT p.id,p.name FROM products p
    WHERE p.active AND p.account_id=app_current_account() AND ${productOfActiveStoreSql("p")} AND p.name ILIKE $1 ORDER BY p.name LIMIT 4`, [`%${escapeLike(text)}%`])).rows;
  if (!byName.length) throw new AppError(`Nenhum produto encontrado para “${text}”. Confira o código ou busque pelo nome.`, 404, "NOT_FOUND");
  if (byName.length > 1) throw new AppError(`Mais de um produto encontrado para “${text}” (${byName.map((product) => product.name).join(", ")}${byName.length === 4 ? "…" : ""}). Escolha na lista.`, 409, "AMBIGUOUS");
  return byName[0].id;
}
