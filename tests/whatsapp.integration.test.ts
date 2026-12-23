import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetTenancy } from "./fixtures/tenancy";

/* Avisos pelo WhatsApp de ponta a ponta no banco: os gatilhos gravam os fatos com o papel sem privilégio (como o app em
 * produção), o worker (dono do banco) transforma em mensagens só para quem escolheu o aviso e a loja, e o envio usa uma
 * Evolution API de mentira. */
const url = process.env.TEST_DATABASE_URL;
const suite = describe.runIf(Boolean(url));
const role = "coliseu_whatsapp_test";

suite("avisos pelo WhatsApp: fatos, mensagens, avisos diários, envio e isolamento", () => {
  let owner: pg.Client;
  let workerDb: pg.Pool;
  const password = randomBytes(27).toString("base64url");
  let pool: typeof import("@/db").pool;
  let runWithScope: typeof import("@/db/scope").runWithScope;
  let svc: typeof import("@/modules/whatsapp/service");
  let worker: typeof import("@/modules/whatsapp/worker");
  let sales: typeof import("@/modules/sales/service");

  let accountA: string; let storeA1: string; let storeA2: string; let accountB: string; let storeB1: string;
  let adminA: string; let adminB: string;
  let booster: string; let coke: string;
  const inA = <T>(run: () => Promise<T>, store = storeA1) => runWithScope({ accountId: accountA, storeId: store, storeIds: [store] }, run);
  const inB = <T>(run: () => Promise<T>) => runWithScope({ accountId: accountB, storeId: storeB1, storeIds: [storeB1] }, run);
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await owner.query<T>(sql, params)).rows[0];
  const rows = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await owner.query<T>(sql, params)).rows;
  const setStock = (product: string, quantity: number, store = storeA1) =>
    inA(() => pool.query("UPDATE product_stock SET quantity=$2,updated_at=now() WHERE product_id=$1 AND store_id=$3", [product, quantity, store]), store);
  const facts = () => rows<{ kind: string; ref_id: string; payload: { quantity: number; minimum: number } | null }>("SELECT kind,ref_id,payload FROM notification_events ORDER BY id");
  const messages = () => rows<{ kind: string; phone: string; body: string; status: string; store_id: string | null; contact_id: string | null }>("SELECT kind,phone,body,status,store_id,contact_id FROM whatsapp_messages ORDER BY created_at,phone");
  const contact = (name: string, phone: string, events: string[], storeIds: string[] = []) => inA(() => svc.createContact({ name, phone, events, storeIds }, adminA));

  beforeAll(async () => {
    if (!url || !new URL(url).pathname.toLowerCase().includes("test")) throw new Error("TEST_DATABASE_URL deve apontar para um banco com 'test' no nome.");
    owner = new pg.Client({ connectionString: url });
    await owner.connect();
    workerDb = new pg.Pool({ connectionString: url, max: 3 });
    execFileSync(process.execPath, [path.resolve("scripts/create-app-role.mjs")], { env: { ...process.env, DATABASE_URL: url!, APP_DB_ROLE: role, APP_DB_PASSWORD: password }, stdio: "pipe" });
    const target = new URL(url); target.username = role; target.password = password;
    process.env.DATABASE_URL = url;
    process.env.APP_DATABASE_URL = target.toString();
    delete process.env.EVOLUTION_API_URL;
    process.env.APP_URL = "https://pdv.teste";
    delete process.env.EVOLUTION_API_KEY;
    ({ pool } = await import("@/db"));
    ({ runWithScope } = await import("@/db/scope"));
    svc = await import("@/modules/whatsapp/service");
    worker = await import("@/modules/whatsapp/worker");
    sales = await import("@/modules/sales/service");
  }, 120_000);
  afterAll(async () => {
    await pool?.end();
    await workerDb?.end();
    await owner?.query(`DROP OWNED BY ${role}`).catch(() => undefined);
    await owner?.query(`DROP ROLE IF EXISTS ${role}`);
    await owner?.end();
  });

  beforeEach(async () => {
    await resetTenancy(owner);
    await owner.query("TRUNCATE notification_job_runs");
    accountA = (await one<{ id: string }>("SELECT id FROM accounts")).id;
    await owner.query("UPDATE accounts SET name='Arena Dourada' WHERE id=$1", [accountA]);
    storeA1 = (await one<{ id: string }>("SELECT id FROM stores")).id;
    await owner.query("UPDATE stores SET name='Loja Centro' WHERE id=$1", [storeA1]);
    storeA2 = (await one<{ id: string }>("INSERT INTO stores (account_id,name) VALUES ($1,'Loja Shopping') RETURNING id", [accountA])).id;
    accountB = (await one<{ id: string }>("INSERT INTO accounts (name) VALUES ('Lojista B') RETURNING id")).id;
    storeB1 = (await one<{ id: string }>("INSERT INTO stores (account_id,name) VALUES ($1,'Loja B') RETURNING id", [accountB])).id;
    await owner.query("INSERT INTO payment_methods(code,name,sort_order) VALUES ('PIX','PIX',1) ON CONFLICT DO NOTHING");
    await owner.query("INSERT INTO store_payment_methods(store_id,code) VALUES ($1,'PIX'),($2,'PIX'),($3,'PIX') ON CONFLICT DO NOTHING", [storeA1, storeA2, storeB1]);
    adminA = (await one<{ id: string }>("INSERT INTO users(name,email,password_hash,role,account_id,is_account_owner) VALUES ('Ana','ana@zap.test','x','ADMIN',$1,true) RETURNING id", [accountA])).id;
    adminB = (await one<{ id: string }>("INSERT INTO users(name,email,password_hash,role,account_id,is_account_owner) VALUES ('Beto','beto@zap.test','x','ADMIN',$1,true) RETURNING id", [accountB])).id;
    const unit = (await one<{ id: string }>("INSERT INTO units(code,name) VALUES ('UN','Unidade') ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id")).id;
    const categoryA = (await one<{ id: string }>("INSERT INTO categories(name,account_id) VALUES ('Geral',$1) RETURNING id", [accountA])).id;
    const categoryB = (await one<{ id: string }>("INSERT INTO categories(name,account_id) VALUES ('Geral',$1) RETURNING id", [accountB])).id;
    const product = async (sku: string, name: string, minimum: number, stock: number, store: string, account: string, category: string) => {
      const id = (await one<{ id: string }>("INSERT INTO products(sku,name,category_id,unit_id,cost_cents,sale_price_cents,max_discount_bps,minimum_stock,account_id,store_id) VALUES ($1,$2,$3,$4,300,1000,0,$5,$6,NULL) RETURNING id", [sku, name, category, unit, minimum, account])).id;
      await owner.query("INSERT INTO product_stock(product_id,store_id,quantity,cost_cents) VALUES ($1,$2,$3,300)", [id, store, stock]);
      return id;
    };
    booster = await product("BOOSTER", "Booster Coleção X", 3, 10, storeA1, accountA, categoryA);
    await owner.query("INSERT INTO product_stock(product_id,store_id,quantity,cost_cents) VALUES ($1,$2,10,300)", [booster, storeA2]);
    coke = await product("COCA", "Coca-Cola lata", 0, 1, storeA1, accountA, categoryA);
    await product("CARTA", "Carta do lojista B", 2, 5, storeB1, accountB, categoryB);
  });

  it("o estoque avisa só ao cruzar o mínimo e ao zerar, uma vez, gravado pelo papel sem privilégio", async () => {
    await setStock(booster, 5);
    await setStock(booster, 3);   // 5 → 3: chegou ao mínimo
    await setStock(booster, 2);   // já estava baixo: nada
    await setStock(booster, 0);   // zerou
    await setStock(booster, 4);   // subiu: nada
    await setStock(booster, 1);   // 4 → 1: baixo de novo
    await setStock(coke, 0);      // sem mínimo: só o zerado
    expect((await facts()).map((fact) => `${fact.kind}:${fact.ref_id === booster ? "booster" : "coca"}:${fact.payload?.quantity}`)).toEqual([
      "LOW_STOCK:booster:3", "OUT_OF_STOCK:booster:0", "LOW_STOCK:booster:1", "OUT_OF_STOCK:coca:0"]);
    // Produto desativado não avisa.
    await owner.query("UPDATE products SET active=false WHERE id=$1", [booster]);
    await setStock(booster, 0);
    expect(await facts()).toHaveLength(4);
  });

  it("venda vira mensagem só para os contatos que escolheram vendas daquela loja, e cada fato é tratado uma vez", async () => {
    await contact("Ana dona", "(11) 98765-4321", ["SALE", "OUT_OF_STOCK"]);
    await contact("Gerente Shopping", "(11) 91111-2222", ["SALE"], [storeA2]);
    await contact("Contador", "(11) 93333-4444", ["PAYABLES_DUE"]);
    await inB(() => svc.createContact({ name: "Beto", phone: "(21) 99999-0000", events: ["SALE"], storeIds: [] }, adminB));
    await owner.query("DELETE FROM whatsapp_messages"); // as confirmações de cadastro não interessam aqui

    await inA(() => sales.createSale({ items: [{ productId: booster, quantity: 2, discountBasisPoints: 0 }, { productId: coke, quantity: 1, discountBasisPoints: 0 }], payments: [{ methodCode: "PIX", amountAppliedCents: 3000 }] }, adminA));
    expect((await facts()).map((fact) => fact.kind).sort()).toEqual(["OUT_OF_STOCK", "SALE"]);

    expect(await worker.processEvents(workerDb)).toBe(2);
    expect(await worker.processEvents(workerDb)).toBe(0);
    const sent = await messages();
    expect(sent.map((message) => `${message.phone}:${message.kind}`).sort()).toEqual(["5511987654321:OUT_OF_STOCK", "5511987654321:SALE"]);
    const sale = sent.find((message) => message.kind === "SALE")!;
    expect(sale.body).toContain("*Nova venda* · Loja Centro");
    expect(sale.body).toContain("*R$ 30,00*");
    expect(sale.body).toContain("PIX R$ 30,00");
    expect(sale.body).toContain("Operador: Ana");
    expect(sale.body).toContain("• Booster Coleção X ×2\n• Coca-Cola lata");
    expect(sale.body).toMatch(new RegExp(`👉 Ver no sistema: https://pdv\\.teste/abrir/venda/\\d+\\?loja=${storeA1}`));
    expect(sent.find((message) => message.kind === "OUT_OF_STOCK")!.body).toContain("• Coca-Cola lata");
  });

  it("venda de fechamento de comanda traz o nome de quem estava na comanda", async () => {
    await contact("Ana dona", "(11) 98765-4321", ["SALE"]);
    await owner.query("DELETE FROM whatsapp_messages");
    await owner.query("UPDATE product_stock SET quantity=50 WHERE product_id=$1 AND store_id=$2", [coke, storeA1]);
    await inA(() => sales.createSale({ items: [{ productId: coke, quantity: 1, discountBasisPoints: 0 }], payments: [{ methodCode: "PIX", amountAppliedCents: 1000 }] }, adminA));
    const saleId = (await owner.query<{ id: number }>("SELECT max(id) id FROM sales")).rows[0].id;
    const sale = (await owner.query<{ store_id: string; operator_id: string }>("SELECT store_id,operator_id FROM sales WHERE id=$1", [saleId])).rows[0];
    const player = (await owner.query<{ id: string }>("INSERT INTO players(name,account_id) VALUES ('Carlos Mesa',$1) RETURNING id", [accountA])).rows[0].id;
    const comanda = (await owner.query<{ id: string }>("INSERT INTO comandas(store_id,number) VALUES ($1,12) RETURNING id", [sale.store_id])).rows[0].id;
    const session = (await owner.query<{ id: string }>(
      "INSERT INTO comanda_sessions(store_id,comanda_id,player_id,status,opened_by_id,sale_id) VALUES ($1,$2,$3,'CLOSED',$4,$5) RETURNING id", [sale.store_id, comanda, player, sale.operator_id, saleId])).rows[0].id;
    await owner.query("UPDATE sales SET comanda_session_id=$1 WHERE id=$2", [session, saleId]);
    await worker.processEvents(workerDb);
    const body = (await messages()).find((message) => message.kind === "SALE")!.body;
    expect(body).toContain("Comanda 0012");
    expect(body).toContain("Cliente da comanda: *Carlos Mesa*");
  });

  it("contas a pagar saem às 8h com as de hoje e as atrasadas, uma vez por dia; o resumo sai às 21h", async () => {
    await contact("Ana dona", "(11) 98765-4321", ["PAYABLES_DUE", "DAILY_SUMMARY"], [storeA1]);
    await owner.query("DELETE FROM whatsapp_messages");
    const payable = async (name: string, due: string, cents: number, settled = 0) => {
      const account = (await one<{ id: string }>("INSERT INTO financial_accounts(store_id,type,description,counterparty_name,issue_date,total_cents) VALUES ($1,'PAYABLE',$2,$2,'2026-12-01',$3) RETURNING id", [storeA1, name, cents])).id;
      await owner.query("INSERT INTO financial_installments(store_id,account_id,installment_number,due_date,amount_cents,settled_cents,status) VALUES ($1,$2,1,$3,$4,$5,$6)", [storeA1, account, due, cents, settled, settled ? "PARTIAL" : "OPEN"]);
    };
    await payable("Distribuidora", "2026-12-22", 30000);
    await payable("Aluguel", "2026-12-18", 200000, 50000);
    await payable("Fornecedor futuro", "2026-12-28", 9900);

    expect(await worker.runDailyJobs(workerDb, new Date("2026-12-22T10:30:00Z"))).toBe(0); // 7h30 em São Paulo: cedo
    expect(await worker.runDailyJobs(workerDb, new Date("2026-12-22T11:05:00Z"))).toBe(1); // 8h05
    expect(await worker.runDailyJobs(workerDb, new Date("2026-12-22T12:00:00Z"))).toBe(0); // já saiu hoje
    const [bills] = await messages();
    expect(bills.kind).toBe("PAYABLES_DUE");
    expect(bills.body).toContain("*Vencem hoje* (1) · R$ 300,00");
    expect(bills.body).toContain("• Aluguel · R$ 1.500,00 · venceu 18/12/2026");
    expect(bills.body).not.toContain("Fornecedor futuro");

    expect(await worker.runDailyJobs(workerDb, new Date("2026-12-23T00:10:00Z"))).toBe(1); // 21h10 do dia 22
    const summary = (await messages()).find((message) => message.kind === "DAILY_SUMMARY")!;
    expect(summary.body).toContain("*Resumo do dia* · Loja Centro · 22/12/2026");
  });

  it("envia a fila só com o número conectado, marca falha definitiva e tenta de novo depois nas passageiras", async () => {
    await contact("Ana dona", "(11) 98765-4321", ["SALE"]);
    await contact("Número errado", "(11) 90000-0000", ["SALE"]);
    await contact("Sem sinal", "(11) 95555-5555", ["SALE"]);
    const { EvolutionError } = await import("@/modules/whatsapp/evolution");
    const sentTo: string[] = [];
    let state = "close";
    const fake = {
      connectionState: async () => state,
      sendText: async (phone: string) => {
        if (phone === "5511900000000") throw new EvolutionError("Este número não tem WhatsApp.", 400, true);
        if (phone === "5511955555555") throw new EvolutionError("Evolution API respondeu 500", 500);
        sentTo.push(phone);
      },
    } as unknown as import("@/modules/whatsapp/evolution").EvolutionClient;

    expect(await worker.sendPending(workerDb, fake, { pauseMs: 0 })).toMatchObject({ state: "close", sent: 0 });
    state = "open";
    expect(await worker.sendPending(workerDb, fake, { pauseMs: 0 })).toMatchObject({ state: "open", sent: 1, failed: 1 });
    expect(sentTo).toEqual(["5511987654321"]);
    const status = Object.fromEntries((await messages()).map((message) => [message.phone, message.status]));
    expect(status).toEqual({ "5511987654321": "SENT", "5511900000000": "FAILED", "5511955555555": "PENDING" });
    // A passageira só volta depois do intervalo; mensagem com mais de 24 horas expira em vez de sair atrasada.
    expect(await worker.sendPending(workerDb, fake, { pauseMs: 0 })).toMatchObject({ sent: 0, failed: 0 });
    await owner.query("UPDATE whatsapp_messages SET created_at=now()-interval '25 hours' WHERE phone='5511955555555'");
    await worker.sendPending(workerDb, fake, { pauseMs: 0 });
    expect((await one<{ status: string }>("SELECT status FROM whatsapp_messages WHERE phone='5511955555555'")).status).toBe("EXPIRED");
  });

  it("reenvia na hora as mensagens que falharam ou expiraram, só do próprio lojista e de contato ativo", async () => {
    const ana = await contact("Ana reenvio", "(11) 98765-4321", ["SALE"]);
    await contact("Sem sinal", "(11) 95555-5555", ["SALE"]);
    const { EvolutionError } = await import("@/modules/whatsapp/evolution");
    let down = true;
    const fake = {
      connectionState: async () => "open",
      sendText: async () => { if (down) throw new EvolutionError("Número sem WhatsApp.", 400, true); },
    } as unknown as import("@/modules/whatsapp/evolution").EvolutionClient;
    await worker.sendPending(workerDb, fake, { pauseMs: 0 });
    expect((await messages()).map((message) => message.status)).toEqual(["FAILED", "FAILED"]);
    expect(await inA(() => svc.resendableCount())).toBe(2);

    // uma só: volta para a fila pronta para sair no próximo ciclo, sem erro nem tentativas antigas
    const first = (await one<{ id: string }>("SELECT id FROM whatsapp_messages WHERE contact_id=$1", [ana])).id;
    expect(await inA(() => svc.resendMessages(adminA, first))).toBe(1);
    expect(await one("SELECT status,attempts,error FROM whatsapp_messages WHERE id=$1", [first])).toEqual({ status: "PENDING", attempts: 0, error: null });
    down = false;
    expect(await worker.sendPending(workerDb, fake, { pauseMs: 0 })).toMatchObject({ sent: 1 });
    expect((await one<{ status: string }>("SELECT status FROM whatsapp_messages WHERE id=$1", [first])).status).toBe("SENT");
    await expect(inA(() => svc.resendMessages(adminA, first))).rejects.toMatchObject({ code: "WHATSAPP_RESEND_REFUSED" });

    // todas as que falharam; o expirado também volta
    await owner.query("UPDATE whatsapp_messages SET status='EXPIRED',error='Não saiu em 24 horas' WHERE status='FAILED'");
    expect(await inA(() => svc.resendMessages(adminA))).toBe(1);
    expect(await inA(() => svc.resendMessages(adminA))).toBe(0);
    expect(await one("SELECT count(*)::int n FROM audit_logs WHERE action='WHATSAPP_RESEND'")).toEqual({ n: 2 });

    // outro lojista não alcança a mensagem; contato com avisos pausados não recebe reenvio
    await owner.query("UPDATE whatsapp_messages SET status='FAILED',error='x' WHERE id=$1", [first]);
    await expect(inB(() => svc.resendMessages(adminB, first))).rejects.toMatchObject({ status: 404 });
    await inA(() => svc.setContactActive(ana, false, adminA));
    await expect(inA(() => svc.resendMessages(adminA, first))).rejects.toMatchObject({ code: "WHATSAPP_RESEND_REFUSED" });
  });

  it("cada lojista só vê e só mexe nos próprios contatos e mensagens; número repetido é recusado", async () => {
    const id = await contact("Ana dona", "(11) 98765-4321", ["SALE"]);
    await inB(() => svc.createContact({ name: "Beto", phone: "(21) 99999-0000", events: ["SALE"], storeIds: [] }, adminB));
    expect((await inA(() => svc.listContacts())).map((row) => row.name)).toEqual(["Ana dona"]);
    expect((await inB(() => svc.listContacts())).map((row) => row.name)).toEqual(["Beto"]);
    expect((await inB(() => svc.recentMessages())).map((row) => row.contact_name)).toEqual(["Beto"]);
    await expect(inB(() => svc.deleteContact(id, adminB))).rejects.toThrow(/não encontrado/);
    await expect(contact("Outra Ana", "+55 11 98765-4321", [])).rejects.toThrow(/já está cadastrado/);
    // Loja de outro lojista não entra no filtro de lojas.
    await expect(contact("Intruso", "(11) 97777-6666", ["SALE"], [storeB1])).rejects.toThrow(/Loja inválida/);
    // Marcar todas as lojas grava "todas" (vale também para as abertas depois).
    const all = await contact("Todas", "(11) 96666-1111", ["SALE"], [storeA1, storeA2]);
    expect((await one<{ store_ids: string[] }>("SELECT store_ids FROM whatsapp_contacts WHERE id=$1", [all])).store_ids).toEqual([]);
  });

  it("enviar agora: contas a pagar e vendas de hoje, com link, sem duplicar ao clicar de novo", async () => {
    const user = { id: adminA, accountId: accountA, stores: [{ id: storeA1, name: "Loja Centro" }, { id: storeA2, name: "Loja Shopping" }] };
    await expect(inA(() => svc.sendNow("PAYABLES_DUE", user))).rejects.toThrow(/Nenhum contato ativo recebe "Contas a pagar"/);
    await contact("Ana dona", "(11) 98765-4321", ["PAYABLES_DUE", "DAILY_SUMMARY"]);
    await owner.query("DELETE FROM whatsapp_messages");
    const account = (await one<{ id: string }>("INSERT INTO financial_accounts(store_id,type,description,counterparty_name,issue_date,total_cents) VALUES ($1,'PAYABLE','Boleto','Distribuidora','2026-12-01',12000) RETURNING id", [storeA1])).id;
    await owner.query("INSERT INTO financial_installments(store_id,account_id,installment_number,due_date,amount_cents) VALUES ($1,$2,1,'2020-01-10',12000)", [storeA1, account]);

    expect(await inA(() => svc.sendNow("PAYABLES_DUE", user))).toEqual({ queued: 1, repeated: 0, nothing: ["Loja Shopping"] });
    expect(await inA(() => svc.sendNow("PAYABLES_DUE", user))).toEqual({ queued: 0, repeated: 1, nothing: ["Loja Shopping"] });
    const [bills] = await messages();
    expect(bills.body).toContain("*Atrasadas* (1) · R$ 120,00");
    expect(bills.body).toContain(`👉 Ver no sistema: https://pdv.teste/abrir/contas?loja=${storeA1}`);

    expect((await inA(() => svc.sendNow("DAILY_SUMMARY", user))).queued).toBe(2);
    const summaries = (await messages()).filter((message) => message.kind === "DAILY_SUMMARY");
    expect(summaries.map((message) => message.store_id).sort()).toEqual([storeA1, storeA2].sort());
    expect(summaries[0].body).toMatch(/\*Vendas de hoje até \d{2}:\d{2}\*/);
    expect(summaries[0].body).toContain("https://pdv.teste/abrir/vendas?loja=");
  });

  it("o cadastro manda a confirmação ao número; trocar só os avisos não manda de novo", async () => {
    const id = await contact("Ana dona", "(11) 98765-4321", ["SALE", "LOW_STOCK"]);
    let sent = await messages();
    expect(sent.map((message) => message.kind)).toEqual(["CONFIRMATION"]);
    expect(sent[0].body).toContain("*Arena Dourada*");
    expect(sent[0].body).toContain("Avisos: Cada venda, Estoque baixo.");
    await inA(() => svc.updateContact(id, { name: "Ana dona", phone: "(11) 98765-4321", events: ["SALE"], storeIds: [] }, adminA));
    expect(await messages()).toHaveLength(1);
    await inA(() => svc.updateContact(id, { name: "Ana dona", phone: "(11) 91234-5678", events: ["SALE"], storeIds: [] }, adminA));
    sent = await messages();
    expect(sent.map((message) => `${message.kind}:${message.phone}`)).toContain("CONFIRMATION:5511912345678");
    await inA(() => svc.deleteContact(id, adminA));
    expect((await rows<{ status: string }>("SELECT status FROM whatsapp_messages WHERE status='PENDING'"))).toHaveLength(0);
  });
});
