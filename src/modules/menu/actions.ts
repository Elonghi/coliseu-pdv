"use server";
import { revalidatePath } from "next/cache";
import type { ActionState } from "@/modules/admin/actions";
import { requireUser } from "@/modules/auth/session";
import { adminNavigationGroups } from "@/components/admin-navigation";
import { configurableHrefs, saveHiddenMenuItems } from "./service";

const message = (error: unknown) => error instanceof Error ? error.message : "Não foi possível concluir a operação.";
const refresh = () => revalidatePath("/admin", "layout");

/** O formulário lista os atalhos MARCADOS (visíveis); o que ficou desmarcado é escondido. */
export async function saveMenuAction(_: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireUser("ADMIN");
    const visible = new Set(form.getAll("visible").map(String));
    const all = adminNavigationGroups.flatMap((group) => group.links.map((link) => link[0] as string));
    const hidden = all.filter((href) => configurableHrefs.has(href) && !visible.has(href));
    const count = await saveHiddenMenuItems(hidden, user.id);
    refresh();
    return { ok: count ? `Menu salvo: ${count} atalho(s) escondido(s) para a equipe desta loja.` : "Menu salvo: todos os atalhos estão visíveis." };
  } catch (error) { return { error: message(error) }; }
}

export async function resetMenuAction(): Promise<ActionState> {
  try {
    const user = await requireUser("ADMIN");
    await saveHiddenMenuItems([], user.id);
    refresh();
    return { ok: "Menu completo restaurado." };
  } catch (error) { return { error: message(error) }; }
}
