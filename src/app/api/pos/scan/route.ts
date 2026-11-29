import { errorResponse } from "@/lib/errors";
import { hasPermission, permissions } from "@/modules/auth/permissions";
import { requireApiUser } from "@/modules/auth/session";
import { resolveScan } from "@/modules/sales/scan";

export async function GET(request: Request) {
  try {
    const user = await requireApiUser();
    const code = new URL(request.url).searchParams.get("code")?.slice(0, 500) ?? "";
    const result = await resolveScan(code, { canViewComandas: hasPermission(user, permissions.CASH_MANAGE) });
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return errorResponse(error); }
}
