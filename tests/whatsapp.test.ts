import { describe, expect, it } from "vitest";
import { createEvolutionClient, EvolutionError, evolutionConfig } from "@/modules/whatsapp/evolution";
import { noticeKinds } from "@/modules/whatsapp/kinds";
import { resolveTarget, safeNextPath, systemLink } from "@/modules/whatsapp/links";
import { formatPhone, normalizePhone } from "@/modules/whatsapp/phone";
import { compose, dailySummaryMessage, lowStockMessage, outOfStockMessage, payablesMessage, saleMessage } from "@/modules/whatsapp/render";
import { localParts } from "@/modules/whatsapp/worker";

describe("telefone do WhatsApp", () => {
  it("aceita o jeito que as pessoas digitam e põe o 55 quando falta", () => {
    expect(normalizePhone("(11) 98765-4321")).toBe("5511987654321");
    expect(normalizePhone("11 3456-7890")).toBe("551134567890");
    expect(normalizePhone("+55 11 98765-4321")).toBe("5511987654321");
    expect(normalizePhone("5511987654321")).toBe("5511987654321");
    expect(normalizePhone("011 98765-4321")).toBe("5511987654321");
    expect(normalizePhone("+1 415 555 0100")).toBe("14155550100");
    expect(normalizePhone("0055 21 99999-0000")).toBe("5521999990000");
  });
  it("recusa o que não é telefone", () => {
    for (const value of ["", "abc", "1234", "+55 11 1234", "(11) 98765-43210"]) expect(normalizePhone(value), value).toBeNull();
  });
  it("mostra no formato brasileiro", () => {
    expect(formatPhone("5511987654321")).toBe("+55 (11) 98765-4321");
    expect(formatPhone("14155550100")).toBe("+14155550100");
  });
});

describe("textos das mensagens", () => {
  it("junta linhas sem deixar linha em branco sobrando", () => {
    expect(compose(["a", "", "", null, "b", false, "", undefined])).toBe("a\n\nb");
    expect(compose(["", "a"])).toBe("a");
  });

  it("venda: número, total, pagamentos, operador, comanda e itens", () => {
    const text = saleMessage({
      storeName: "Loja Centro", saleId: 42, createdAt: "2026-12-22T15:30:00Z", operatorName: "Bia", totalCents: 15000, discountCents: 500,
      payments: [{ method: "PIX", cents: 10000 }, { method: "Dinheiro", cents: 5000 }], items: [{ name: "Booster", quantity: 3 }, { name: "Coca-Cola", quantity: 1 }], comandaNumber: 7, comandaPlayer: "João Silva",
    });
    expect(text).toContain("*Nova venda* · Loja Centro");
    expect(text).toContain("VEN-000042 · 12:30 · *R$ 150,00*");
    expect(text).toContain("PIX R$ 100,00 · Dinheiro R$ 50,00");
    expect(text).toContain("Desconto: R$ 5,00");
    expect(text).toContain("Operador: Bia · Comanda 0007");
    expect(text).toContain("Cliente da comanda: *João Silva*");
    expect(text).toContain("• Booster ×3\n• Coca-Cola");
    expect(text).not.toMatch(/\n\n\n/);
  });

  it("venda sem comanda não traz linha de cliente", () => {
    const text = saleMessage({ storeName: "L", saleId: 1, createdAt: "2026-12-22T15:30:00Z", operatorName: "Bia", totalCents: 100, discountCents: 0, payments: [], items: [], comandaPlayer: "João" });
    expect(text).not.toContain("Cliente da comanda");
  });

  it("resumo do dia sem vendas ainda sai, dizendo que não houve venda", () => {
    const text = dailySummaryMessage({ storeName: "Loja", date: "2026-12-22", count: 0, totalCents: 0, discountCents: 0, canceled: 0, payments: [] });
    expect(text).toContain("*Resumo do dia* · Loja · 22/12/2026");
    expect(text).toContain("Nenhuma venda hoje.");
  });

  it("contas a pagar separa as de hoje das atrasadas, com os totais", () => {
    const text = payablesMessage("Loja", "2026-12-22",
      [{ counterparty: "Distribuidora", description: "NF 1", dueDate: "2026-12-22", openCents: 30000 }],
      [{ counterparty: "Aluguel", description: "Dez", dueDate: "2026-12-18", openCents: 200000 }, { counterparty: "Luz", description: "Nov", dueDate: "2026-12-10", openCents: 15000 }]);
    expect(text).toContain("*Vencem hoje* (1) · R$ 300,00");
    expect(text).toContain("*Atrasadas* (2) · R$ 2.150,00");
    expect(text).toContain("• Aluguel · R$ 2.000,00 · venceu 18/12/2026");
  });

  it("lista longa é cortada em 15 linhas", () => {
    const products = Array.from({ length: 20 }, (_, index) => ({ name: `Produto ${index + 1}`, quantity: 1, minimum: 5 }));
    const text = lowStockMessage("Loja", products);
    expect(text).toContain("• Produto 15: 1 (mínimo 5)");
    expect(text).not.toContain("Produto 16:");
    expect(text).toContain("… e mais 5");
  });
});

describe("links do sistema nas mensagens", () => {
  const store = "11111111-2222-3333-4444-555555555555";
  it("monta o link pela loja do aviso, a partir do APP_URL", () => {
    expect(systemLink({ kind: "venda", id: 42 }, store, "https://pdv.loja.com.br")).toBe(`https://pdv.loja.com.br/abrir/venda/42?loja=${store}`);
    expect(systemLink({ kind: "contas", due: "TODAY" }, store, "https://pdv.loja.com.br")).toBe(`https://pdv.loja.com.br/abrir/contas-hoje?loja=${store}`);
    expect(systemLink({ kind: "estoque-baixo" }, store, null)).toBeNull();
  });
  it("cada destino abre a tela certa, e o resto é recusado", () => {
    expect(resolveTarget(["venda", "42"])).toBe("/admin/sales/42");
    expect(resolveTarget(["contas"])).toBe("/admin/finance?tab=pagar&type=PAYABLE&due=OVERDUE");
    expect(resolveTarget(["contas-hoje"])).toBe("/admin/finance?tab=pagar&type=PAYABLE&due=TODAY");
    expect(resolveTarget(["estoque-baixo"])).toBe("/admin/stock?status=low");
    expect(resolveTarget(["estoque-zerado"])).toBe("/admin/stock?status=empty");
    expect(resolveTarget(["nota", store])).toBe(`/admin/fiscal/${store}`);
    expect(resolveTarget(["vendas"])).toBe("/admin/sales");
    for (const bad of [["venda", "abc"], ["nota", "1"], ["contas", "x"], ["admin"], [], ["venda", "1", "extra"]]) expect(resolveTarget(bad), bad.join("/")).toBeNull();
  });
  it("depois do login só volta para endereço deste sistema", () => {
    expect(safeNextPath("/abrir/contas?loja=1")).toBe("/abrir/contas?loja=1");
    for (const bad of ["//evil.com", "/\\evil.com", "https://evil.com", "evil", "/a b", "", null]) expect(safeNextPath(bad), String(bad)).toBeNull();
  });
  it("os avisos levam a linha 'Ver no sistema'", () => {
    const link = "https://pdv.loja.com.br/abrir/estoque-zerado?loja=x";
    expect(outOfStockMessage("Loja", [{ name: "Coca" }], link)).toMatch(/• Coca\n\n👉 Ver no sistema: https:\/\/pdv\.loja\.com\.br\/abrir\/estoque-zerado\?loja=x$/);
    expect(payablesMessage("Loja", "2026-12-22", [], [{ counterparty: "A", description: "", dueDate: "2026-12-20", openCents: 100 }], "https://x/abrir/contas?loja=1")).toContain("👉 Ver no sistema: https://x/abrir/contas?loja=1");
    expect(outOfStockMessage("Loja", [{ name: "Coca" }])).not.toContain("Ver no sistema");
  });
  it("o resumo pedido antes do fim do dia diz até que horas vai", () => {
    const text = dailySummaryMessage({ storeName: "Loja", date: "2026-12-22", count: 2, totalCents: 5000, discountCents: 0, canceled: 0, payments: [], until: "2026-12-22T18:42:00Z" });
    expect(text).toContain("*Vendas de hoje até 15:42* · Loja · 22/12/2026");
  });
});

describe("horário dos avisos diários", () => {
  it("usa a data e a hora de São Paulo, não a do servidor", () => {
    expect(localParts(new Date("2026-12-22T10:59:00Z"))).toEqual({ date: "2026-12-22", hour: 7 });
    expect(localParts(new Date("2026-12-23T02:30:00Z"))).toEqual({ date: "2026-12-22", hour: 23 });
  });
  it("os avisos são os mesmos da checagem do banco", () => {
    expect([...noticeKinds]).toEqual(["SALE", "DAILY_SUMMARY", "PAYABLES_DUE", "LOW_STOCK", "OUT_OF_STOCK", "NEW_INVOICE"]);
  });
});

describe("cliente da Evolution API", () => {
  type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
  const fake = (respond: (call: Call) => { status: number; body?: unknown } | Error) => {
    const calls: Call[] = [];
    const fetcher = (async (input: string, init: RequestInit) => {
      const call = { url: input, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined };
      calls.push(call);
      const result = respond(call);
      if (result instanceof Error) throw result;
      return new Response(result.body === undefined ? "" : JSON.stringify(result.body), { status: result.status });
    }) as unknown as typeof fetch;
    return { calls, client: createEvolutionClient({ url: "http://evolution-api:8080", apiKey: "chave", instance: "coliseu-pdv" }, fetcher) };
  };

  it("lê a configuração do ambiente e fica desligada sem URL ou chave", () => {
    expect(evolutionConfig({ EVOLUTION_API_URL: "http://x:8080/", EVOLUTION_API_KEY: "k" })).toEqual({ url: "http://x:8080", apiKey: "k", instance: "coliseu-pdv" });
    expect(evolutionConfig({ EVOLUTION_API_URL: "http://x:8080" })).toBeNull();
  });

  it("envia texto com number e text no corpo e a chave no cabeçalho apikey", async () => {
    const { calls, client } = fake(() => ({ status: 201, body: { key: { id: "1" }, status: "PENDING" } }));
    await client.sendText("5511987654321", "Olá");
    expect(calls[0]).toMatchObject({ url: "http://evolution-api:8080/message/sendText/coliseu-pdv", method: "POST", body: { number: "5511987654321", text: "Olá", linkPreview: false } });
    expect(calls[0].headers.apikey).toBe("chave");
  });

  it("entende o estado da conexão e a instância que ainda não existe", async () => {
    expect(await fake(() => ({ status: 200, body: { instance: { instanceName: "coliseu-pdv", state: "open" } } })).client.connectionState()).toBe("open");
    expect(await fake(() => ({ status: 200, body: { instance: { state: "connecting" } } })).client.connectionState()).toBe("connecting");
    expect(await fake(() => ({ status: 404, body: { status: 404, error: "Not Found" } })).client.connectionState()).toBe("missing");
  });

  it("cria a instância antes de pedir o QR Code, se ela não existir", async () => {
    const { calls, client } = fake((call) => {
      if (call.url.includes("connectionState")) return { status: 404 };
      if (call.url.endsWith("/instance/create")) return { status: 201, body: {} };
      return { status: 200, body: { base64: "data:image/png;base64,AAAA", code: "2@x", count: 1 } };
    });
    expect(await client.connect()).toEqual({ state: "connecting", qrBase64: "data:image/png;base64,AAAA", pairingCode: null });
    expect(calls.map((call) => `${call.method} ${call.url.replace("http://evolution-api:8080", "")}`)).toEqual([
      "GET /instance/connectionState/coliseu-pdv", "POST /instance/create", "GET /instance/connect/coliseu-pdv"]);
    expect(calls[1].body).toEqual({ instanceName: "coliseu-pdv", qrcode: true, integration: "WHATSAPP-BAILEYS" });
  });

  it("confere o número no WhatsApp e usa o jid que ele devolve (nono dígito)", async () => {
    expect(await fake(() => ({ status: 200, body: [{ exists: true, jid: "551187654321@s.whatsapp.net", number: "5511987654321" }] })).client.whatsappNumber("5511987654321")).toBe("551187654321");
    expect(await fake(() => ({ status: 200, body: [{ exists: false, number: "5511987654321" }] })).client.whatsappNumber("5511987654321")).toBeNull();
  });

  it("explica as falhas: chave recusada, número sem WhatsApp (definitiva) e serviço fora do ar", async () => {
    const key = await fake(() => ({ status: 401, body: { status: 401, error: "Unauthorized" } })).client.sendText("55119", "x").catch((error) => error);
    expect(key).toBeInstanceOf(EvolutionError);
    expect(key.message).toMatch(/recusou a chave/);
    const missing = await fake(() => ({ status: 400, body: { status: 400, error: "Bad Request", response: { message: [{ exists: false, jid: "5511@s.whatsapp.net" }] } } })).client.sendText("5511", "x").catch((error) => error);
    expect(missing.message).toBe("Este número não tem WhatsApp.");
    expect(missing.permanent).toBe(true);
    const down = await fake(() => Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } })).client.sendText("5511", "x").catch((error) => error);
    expect(down.status).toBe(0);
    expect(down.message).toMatch(/não respondeu \(ECONNREFUSED\)/);
  });
});
