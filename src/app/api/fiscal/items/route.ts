import { AppError, errorResponse } from "@/lib/errors";
import { permissions } from "@/modules/auth/permissions";
import { requireApiPermission } from "@/modules/auth/session";
import { searchInvoiceItems } from "@/modules/fiscal/item-search";

export const dynamic = "force-dynamic";

/* Notas que trazem um produto: `?mode=barcode&q=<código>` (EAN lido pela pistola) ou `?mode=name&q=<nome>`.
 * Só quem tem a permissão de notas fiscais, e só as lojas que a pessoa enxerga. */
export async function GET(request: Request) {
  try {
    await requireApiPermission(permissions.FISCAL_MANAGE);
    const params = new URL(request.url).searchParams;
    const mode = params.get("mode");
    if (mode !== "barcode" && mode !== "name") throw new AppError("Tipo de busca inválido.", 422, "VALIDATION_ERROR");
    return Response.json(await searchInvoiceItems(mode, params.get("q") ?? ""), { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
