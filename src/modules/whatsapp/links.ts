/* Links do sistema nas mensagens do WhatsApp. Todos passam por /abrir/<destino>?loja=<loja>: a rota troca para a loja do
 * aviso (o dono pode ter várias) e só então abre a tela. Sem login, vai para o login e volta para o link depois de entrar.
 * Os destinos são uma lista fechada: o link nunca leva para fora do sistema nem para um endereço qualquer. */

export type LinkTarget =
  | { kind: "venda"; id: number }
  | { kind: "vendas" }
  | { kind: "contas"; due: "OVERDUE" | "TODAY" }
  | { kind: "estoque-baixo" }
  | { kind: "estoque-zerado" }
  | { kind: "nota"; id: string }
  | { kind: "notas" };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Endereço público do sistema (APP_URL), sem barra no fim. Sem ele, as mensagens saem sem link. */
export function appBaseUrl(env: Record<string, string | undefined> = process.env) {
  const value = env.APP_URL?.trim().replace(/\/+$/, "");
  return value && /^https?:\/\//.test(value) ? value : null;
}

export function systemLink(target: LinkTarget, storeId: string, base = appBaseUrl()) {
  if (!base) return null;
  const path = target.kind === "venda" ? `venda/${target.id}`
    : target.kind === "nota" ? `nota/${target.id}`
      : target.kind === "contas" ? (target.due === "TODAY" ? "contas-hoje" : "contas")
        : target.kind;
  return `${base}/abrir/${path}?loja=${storeId}`;
}

/** Tela de destino de um link /abrir/<destino>, ou null se o destino não existe. */
export function resolveTarget(segments: string[]): string | null {
  const [kind, id, ...rest] = segments;
  if (rest.length) return null;
  switch (kind) {
    case "venda": return id && /^\d{1,10}$/.test(id) ? `/admin/sales/${id}` : null;
    case "vendas": return id ? null : "/admin/sales";
    case "contas": return id ? null : "/admin/finance?tab=pagar&type=PAYABLE&due=OVERDUE";
    case "contas-hoje": return id ? null : "/admin/finance?tab=pagar&type=PAYABLE&due=TODAY";
    case "estoque-baixo": return id ? null : "/admin/stock?status=low";
    case "estoque-zerado": return id ? null : "/admin/stock?status=empty";
    case "nota": return id && UUID.test(id) ? `/admin/fiscal/${id}` : null;
    case "notas": return id ? null : "/admin/fiscal";
    default: return null;
  }
}

/** Caminho interno seguro para voltar depois do login (só deste sistema: começa com uma barra, sem // nem \). */
export function safeNextPath(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  return /^\/(?![/\\])[^\\\s]*$/.test(value) ? value : null;
}
