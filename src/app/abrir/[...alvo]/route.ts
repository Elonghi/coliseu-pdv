import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { shouldUseSecureSessionCookie } from "@/lib/security";
import { getCurrentUser } from "@/modules/auth/session";
import { STORE_COOKIE } from "@/modules/auth/stores";
import { resolveTarget } from "@/modules/whatsapp/links";

/* Links das mensagens do WhatsApp (/abrir/<destino>?loja=<loja>). Troca para a loja do aviso, se a pessoa tem acesso a ela,
 * e abre a tela. Sem login, vai para o login e volta para cá depois de entrar. Destino desconhecido cai no painel. */
export async function GET(request: Request, { params }: { params: Promise<{ alvo: string[] }> }) {
  const { alvo } = await params;
  const url = new URL(request.url);
  const destination = resolveTarget(alvo) ?? "/admin";
  const user = await getCurrentUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`);
  const store = url.searchParams.get("loja");
  if (store && user.stores.some((item) => item.id === store)) {
    (await cookies()).set(STORE_COOKIE, store, { httpOnly: true, secure: shouldUseSecureSessionCookie(), sameSite: "lax", path: "/", maxAge: 365 * 86_400 });
  }
  redirect(destination);
}
