import { permissions } from "@/modules/auth/permissions";
import { requirePermission } from "@/modules/auth/session";

/* A premiação baixa estoque sem venda: só quem pode mexer no estoque. */
export default async function PrizesLayout({ children }: { children: React.ReactNode }) {
  await requirePermission(permissions.STOCK_MANAGE);
  return children;
}
