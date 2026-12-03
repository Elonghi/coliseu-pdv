import { AppError, errorResponse } from "@/lib/errors";
import { permissions } from "@/modules/auth/permissions";
import { requireApiPermission } from "@/modules/auth/session";
import { lookupProduct } from "@/modules/sales/scan";

export const dynamic = "force-dynamic";

/* O produto lido pela pistola na tela de premiação: código de barras ou SKU exatos, na loja ativa. Produto inativo pode ser premiado; sem estoque, não. */
export async function GET(request: Request) {
  try {
    await requireApiPermission(permissions.STOCK_MANAGE);
    const code = new URL(request.url).searchParams.get("code")?.trim().slice(0, 200) ?? "";
    if (!code) throw new AppError("Nenhum código lido.", 422, "VALIDATION_ERROR");
    const found = await lookupProduct(code);
    if (!found) throw new AppError(`Código ${code} não está vinculado a nenhum produto.`, 404, "NOT_FOUND");
    const { active, ...product } = found;
    if (product.stockQuantity <= 0) throw new AppError(`${product.name} está sem estoque nesta loja.`, 409, "INSUFFICIENT_STOCK");
    return Response.json({ product, inactive: !active }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
