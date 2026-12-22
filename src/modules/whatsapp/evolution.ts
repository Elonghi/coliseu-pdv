/* Cliente da Evolution API (v2.3, integração Baileys), que roda no mesmo compose do PDV e guarda a sessão do WhatsApp do
 * número da plataforma. Contratos conferidos no código da v2.3.8: envio de texto com `number` e `text` no corpo; conexão por
 * QR em GET /instance/connect; estado em GET /instance/connectionState (open | connecting | close).
 *
 * Variáveis: EVOLUTION_API_URL (ex.: http://evolution-api:8080), EVOLUTION_API_KEY (a chave global da Evolution) e
 * EVOLUTION_INSTANCE (nome da instância; padrão coliseu-pdv). Sem URL ou chave, a integração fica desligada. */

export type ConnectionState = "open" | "connecting" | "close" | "missing";

export type EvolutionConfig = { url: string; apiKey: string; instance: string };

export function evolutionConfig(env: Record<string, string | undefined> = process.env): EvolutionConfig | null {
  const url = env.EVOLUTION_API_URL?.trim().replace(/\/+$/, "");
  const apiKey = env.EVOLUTION_API_KEY?.trim();
  if (!url || !apiKey) return null;
  return { url, apiKey, instance: env.EVOLUTION_INSTANCE?.trim() || "coliseu-pdv" };
}

export class EvolutionError extends Error {
  constructor(message: string, readonly status: number, readonly permanent = false) { super(message); }
}

type Fetch = typeof fetch;

export function createEvolutionClient(config: EvolutionConfig, fetcher: Fetch = fetch) {
  const instance = encodeURIComponent(config.instance);

  async function call<T>(method: string, path: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
    let response: Response;
    try {
      response = await fetcher(`${config.url}${path}`, {
        method,
        headers: { apikey: config.apiKey, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
    } catch (error) {
      const cause = (error as { cause?: { code?: string } }).cause?.code ?? (error as Error).name;
      throw new EvolutionError(`A Evolution API não respondeu (${cause}). Confira se o serviço evolution-api está no ar.`, 0);
    }
    const text = await response.text();
    let data: unknown = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!response.ok) throw new EvolutionError(describeError(response.status, data), response.status, response.status === 400 || response.status === 422);
    return data as T;
  }

  /** Estado da conexão do número. "missing" = a instância ainda não foi criada (primeira vez). */
  async function connectionState(): Promise<ConnectionState> {
    try {
      const data = await call<{ instance?: { state?: string }; state?: string }>("GET", `/instance/connectionState/${instance}`, undefined, 5_000);
      const state = data?.instance?.state ?? data?.state;
      return state === "open" || state === "connecting" ? state : "close";
    } catch (error) {
      if (error instanceof EvolutionError && error.status === 404) return "missing";
      throw error;
    }
  }

  /** Cria a instância se ainda não existir. */
  async function ensureInstance() {
    if (await connectionState() !== "missing") return;
    await call("POST", "/instance/create", { instanceName: config.instance, qrcode: true, integration: "WHATSAPP-BAILEYS" });
  }

  /** Pede o QR Code para ligar o número (o WhatsApp do celular lê em Aparelhos conectados). Já conectado, volta sem QR. */
  async function connect(): Promise<{ state: ConnectionState; qrBase64: string | null; pairingCode: string | null }> {
    await ensureInstance();
    const data = await call<{ base64?: string; code?: string; pairingCode?: string | null; instance?: { state?: string } }>("GET", `/instance/connect/${instance}`);
    if (data?.instance?.state === "open") return { state: "open", qrBase64: null, pairingCode: null };
    const qr = typeof data?.base64 === "string" && data.base64.startsWith("data:image") ? data.base64 : null;
    return { state: qr ? "connecting" : await connectionState(), qrBase64: qr, pairingCode: data?.pairingCode ?? null };
  }

  /** Número ligado à instância (para mostrar no painel), quando a Evolution informa. */
  async function connectedNumber(): Promise<string | null> {
    const data = await call<unknown>("GET", `/instance/fetchInstances?instanceName=${instance}`, undefined, 5_000);
    const rows = Array.isArray(data) ? data : [];
    for (const row of rows as Record<string, unknown>[]) {
      const item = (row.instance ?? row) as Record<string, unknown>;
      const owner = (item.ownerJid ?? item.owner ?? item.number) as string | undefined;
      if ((item.name ?? item.instanceName) === config.instance && owner) return owner.replace(/@.*$/, "").replace(/\D/g, "") || null;
    }
    return null;
  }

  const logout = () => call("DELETE", `/instance/logout/${instance}`);
  const restart = () => call("POST", `/instance/restart/${instance}`);

  /** Confere se o número tem WhatsApp. Devolve o número como o WhatsApp o conhece (resolve o nono dígito) ou null. */
  async function whatsappNumber(phone: string): Promise<string | null> {
    const data = await call<unknown>("POST", `/chat/whatsappNumbers/${instance}`, { numbers: [phone] });
    const rows = (Array.isArray(data) ? data : (data as { numbers?: unknown[] } | null)?.numbers ?? []) as { exists?: boolean; jid?: string; number?: string }[];
    const row = rows[0];
    if (!row?.exists) return null;
    return (row.jid ?? row.number ?? phone).replace(/@.*$/, "").replace(/\D/g, "") || phone;
  }

  async function sendText(phone: string, text: string) {
    await call("POST", `/message/sendText/${instance}`, { number: phone, text, linkPreview: false }, 30_000);
  }

  return { connectionState, ensureInstance, connect, connectedNumber, logout, restart, whatsappNumber, sendText };
}

export type EvolutionClient = ReturnType<typeof createEvolutionClient>;

/** Cliente com a configuração do ambiente, ou null se a integração não estiver configurada. */
export function evolutionFromEnv(fetcher?: Fetch) {
  const config = evolutionConfig();
  return config ? createEvolutionClient(config, fetcher) : null;
}

function describeError(status: number, data: unknown) {
  const body = data as { response?: { message?: unknown }; error?: unknown; message?: unknown } | string | null;
  const detail = typeof body === "string" ? body : flatten(body?.response?.message ?? body?.message ?? body?.error);
  if (status === 401 || status === 403) return "A Evolution API recusou a chave (EVOLUTION_API_KEY).";
  if (status === 503 && /LICENSE/i.test(detail)) return "A Evolution API pede ativação de licença (versão 2.4 ou mais nova). Use a imagem v2.3.8 do compose.";
  if (/exists["']?\s*:\s*false|not.*whatsapp|n[aã]o.*whatsapp/i.test(detail)) return "Este número não tem WhatsApp.";
  return `Evolution API respondeu ${status}${detail ? `: ${detail.slice(0, 300)}` : ""}`;
}

function flatten(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(flatten).filter(Boolean).join("; ");
  try { return JSON.stringify(value); } catch { return String(value); }
}
