"use server";
import { revalidatePath } from "next/cache";
import type { ActionState } from "@/modules/admin/actions";
import { permissions } from "@/modules/auth/permissions";
import { requirePermission } from "@/modules/auth/session";
import { formatMoney } from "@/lib/money";
import { confirmFiscalLaunch, dismissFiscalLaunch } from "@/modules/fiscal/launch";

const message = (error: unknown) => error instanceof Error ? error.message : "Não foi possível concluir a operação.";
const refresh = (invoiceId: string) => { revalidatePath(`/admin/fiscal/${invoiceId}`); revalidatePath("/admin/fiscal"); revalidatePath("/admin/finance"); };

export async function confirmFiscalLaunchAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission(permissions.FISCAL_MANAGE);
    const invoiceId = String(form.get("invoiceId") ?? "");
    const result = await confirmFiscalLaunch(invoiceId, { id: user.id, name: user.name });
    refresh(invoiceId);
    return { ok: `Lançamento confirmado: ${result.installments} duplicata(s), ${formatMoney(result.totalCents)}, no contas a pagar.` };
  } catch (error) { return { error: message(error) }; }
}

export async function dismissFiscalLaunchAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requirePermission(permissions.FISCAL_MANAGE);
    const invoiceId = String(form.get("invoiceId") ?? "");
    await dismissFiscalLaunch(invoiceId, String(form.get("reason") ?? ""), { id: user.id, name: user.name });
    refresh(invoiceId);
    return { ok: "Nota marcada como não lançada no contas a pagar." };
  } catch (error) { return { error: message(error) }; }
}
