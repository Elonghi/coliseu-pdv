import { redirect } from "next/navigation";
import { AdminShell } from "@/components/admin-shell";
import { appVersion } from "@/lib/version";
import { requireUser } from "@/modules/auth/session";
import { loadHiddenMenuItems } from "@/modules/menu/service";
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  if (user.isPlatformAdmin && !user.accountId) redirect("/plataforma");
  // Na visão de todas as lojas não há uma loja para escolher o menu: aparece completo.
  const hiddenHrefs = user.consolidated ? [] : await loadHiddenMenuItems(user.activeStoreId);
  return <AdminShell user={user} version={appVersion} hiddenHrefs={hiddenHrefs}>{children}</AdminShell>;
}
