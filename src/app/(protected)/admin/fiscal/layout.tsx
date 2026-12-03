import { FiscalItemSearch } from "@/components/fiscal-item-search";
import { permissions } from "@/modules/auth/permissions";
import { requirePermission } from "@/modules/auth/session";

/* Toda a área fiscal exige a permissão de notas. A busca de itens (por código de barras e por nome do produto) fica aqui para
 * aparecer nas telas de listagem de notas; o componente decide em quais telas se mostra. */
export default async function Layout({ children }: { children: React.ReactNode }) {
  await requirePermission(permissions.FISCAL_MANAGE);
  return <><FiscalItemSearch/>{children}</>;
}
