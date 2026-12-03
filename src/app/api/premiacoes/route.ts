import { errorResponse } from "@/lib/errors";
import { requireSameOrigin } from "@/lib/security";
import { permissions } from "@/modules/auth/permissions";
import { requireApiPermission } from "@/modules/auth/session";
import { createPrizeAward } from "@/modules/prizes/service";

/* Registra uma premiação: baixa o estoque dos produtos lidos, sem venda e sem financeiro. */
export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const user = await requireApiPermission(permissions.STOCK_MANAGE);
    return Response.json(await createPrizeAward(await request.json(), user.id), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
