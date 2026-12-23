"use server";
import { revalidatePath } from "next/cache";
import type { ActionState } from "@/modules/admin/actions";
import { requirePlatformAdmin, requireUser } from "@/modules/auth/session";
import { evolutionFromEnv, type ConnectionState } from "@/modules/whatsapp/evolution";
import { connectionView, type ConnectionView } from "@/modules/whatsapp/platform";
import { createContact, deleteContact, queueTest, resendMessages, sendNow, setContactActive, updateContact, type ContactInput, type SendNowKind } from "@/modules/whatsapp/service";

const message = (error: unknown) => error instanceof Error ? error.message : "Não foi possível concluir a operação.";
const text = (form: FormData, name: string) => String(form.get(name) ?? "");
const refresh = () => revalidatePath("/admin/whatsapp");
const contactInput = (form: FormData): ContactInput => ({
  name: text(form, "name"),
  phone: text(form, "phone"),
  events: form.getAll("events").map(String),
  storeIds: form.getAll("storeIds").map(String),
});

/* ---------- lojista: contatos ---------- */

export async function createContactAction(_: ActionState, form: FormData): Promise<ActionState> {
  try { const user = await requireUser("ADMIN"); await createContact(contactInput(form), user.id); refresh(); return { ok: "Contato cadastrado. Ele recebe uma mensagem de confirmação em instantes." }; }
  catch (error) { return { error: message(error) }; }
}

export async function updateContactAction(_: ActionState, form: FormData): Promise<ActionState> {
  try { const user = await requireUser("ADMIN"); await updateContact(text(form, "id"), contactInput(form), user.id); refresh(); return { ok: "Contato atualizado." }; }
  catch (error) { return { error: message(error) }; }
}

export async function toggleContactAction(_: ActionState, form: FormData): Promise<ActionState> {
  try { const user = await requireUser("ADMIN"); const active = text(form, "active") === "true"; await setContactActive(text(form, "id"), active, user.id); refresh(); return { ok: active ? "Avisos religados." : "Avisos pausados para este contato." }; }
  catch (error) { return { error: message(error) }; }
}

export async function deleteContactAction(_: ActionState, form: FormData): Promise<ActionState> {
  try { const user = await requireUser("ADMIN"); await deleteContact(text(form, "id"), user.id); refresh(); return { ok: "Contato excluído." }; }
  catch (error) { return { error: message(error) }; }
}

export async function testContactAction(_: ActionState, form: FormData): Promise<ActionState> {
  try { const user = await requireUser("ADMIN"); await queueTest(text(form, "id"), user.id); refresh(); return { ok: "Mensagem de teste na fila: chega em alguns segundos se o WhatsApp da plataforma estiver conectado." }; }
  catch (error) { return { error: message(error) }; }
}

export async function resendMessageAction(_: ActionState, form: FormData): Promise<ActionState> {
  try { const user = await requireUser("ADMIN"); await resendMessages(user.id, text(form, "id")); refresh(); return { ok: "Reenviando: chega em alguns segundos se o WhatsApp da plataforma estiver conectado." }; }
  catch (error) { return { error: message(error) }; }
}

export async function resendFailedAction(): Promise<ActionState> {
  try {
    const user = await requireUser("ADMIN");
    const count = await resendMessages(user.id);
    refresh();
    return { ok: count ? `${count} mensagem(ns) voltaram para a fila: saem em alguns segundos se o WhatsApp da plataforma estiver conectado.` : "Nenhuma mensagem com falha para reenviar." };
  } catch (error) { return { error: message(error) }; }
}

async function sendNowAction(kind: SendNowKind): Promise<ActionState> {
  try {
    const user = await requireUser("ADMIN");
    const result = await sendNow(kind, user);
    refresh();
    const none = result.nothing.length ? ` Sem nada para enviar em: ${result.nothing.join(", ")}.` : "";
    if (result.queued) return { ok: `${result.queued} mensagem(ns) na fila: chegam em alguns segundos se o WhatsApp da plataforma estiver conectado.${none}` };
    if (result.repeated) return { ok: "Isso já foi enviado há poucos minutos. Espere um pouco para mandar de novo." };
    return { ok: kind === "PAYABLES_DUE" ? "Nenhuma conta a pagar vencida ou vencendo hoje: nada foi enviado." : "Nada para enviar." };
  } catch (error) { return { error: message(error) }; }
}

export async function sendPayablesNowAction(): Promise<ActionState> { return sendNowAction("PAYABLES_DUE"); }
export async function sendSalesNowAction(): Promise<ActionState> { return sendNowAction("DAILY_SUMMARY"); }

/* ---------- painel do sistema: o número da plataforma ---------- */

export type ConnectResult = { state: ConnectionState | "error"; qr: string | null; error?: string };

function client() {
  const evolution = evolutionFromEnv();
  if (!evolution) throw new Error("A Evolution API não está configurada (EVOLUTION_API_URL e EVOLUTION_API_KEY).");
  return evolution;
}

export async function whatsappStatusAction(): Promise<ConnectionView> {
  await requirePlatformAdmin();
  return connectionView();
}

/** Cria a instância, se preciso, e devolve o QR Code para o celular ler. */
export async function whatsappConnectAction(): Promise<ConnectResult> {
  try {
    await requirePlatformAdmin();
    const result = await client().connect();
    return { state: result.state, qr: result.qrBase64 };
  } catch (error) { return { state: "error", qr: null, error: message(error) }; }
}

export async function whatsappLogoutAction(): Promise<ActionState> {
  try { await requirePlatformAdmin(); await client().logout(); revalidatePath("/plataforma/whatsapp"); return { ok: "Número desconectado. Para ligar de novo, gere um QR Code." }; }
  catch (error) { return { error: message(error) }; }
}

export async function whatsappRestartAction(): Promise<ActionState> {
  try { await requirePlatformAdmin(); await client().restart(); revalidatePath("/plataforma/whatsapp"); return { ok: "Conexão reiniciada. Em alguns segundos o estado se atualiza." }; }
  catch (error) { return { error: message(error) }; }
}
