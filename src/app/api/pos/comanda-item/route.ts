import { errorResponse } from "@/lib/errors";
import { requireSameOrigin } from "@/lib/security";
import { permissions } from "@/modules/auth/permissions";
import { requireApiPermission } from "@/modules/auth/session";
import { addScannedItem } from "@/modules/comandas/service";
import { describeSession } from "@/modules/sales/scan";

/* Lança um produto lido no PDV na conta da comanda ativa, sem abrir a tela da comanda. Mesma permissão de operar comandas. */
export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const user = await requireApiPermission(permissions.CASH_MANAGE);
    const body = (await request.json().catch(() => ({}))) as { sessionId?: string; productId?: string };
    const added = await addScannedItem(String(body.sessionId ?? ""), String(body.productId ?? ""), user.id);
    return Response.json({ added, comanda: await describeSession(String(body.sessionId)) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
