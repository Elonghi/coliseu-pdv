import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetTenancy } from "./fixtures/tenancy";

const url = process.env.TEST_DATABASE_URL;
const suite = describe.runIf(Boolean(url));
const role = "coliseu_prize_test";

/* O app fala com o banco pelo papel sem privilégio: as travas por loja valem de verdade. */
suite("premiação: baixa de estoque sem venda e sem financeiro", () => {
  let owner: pg.Client;
  const password = randomBytes(27).toString("base64url");
  let pool: typeof import("@/db").pool;
  let runWithScope: typeof import("@/db/scope").runWithScope;
  let prizes: typeof import("@/modules/prizes/service");
  let scan: typeof import("@/modules/sales/scan");
  let account: string; let storeA: string; let storeB: string; let adminId: string; let category: string; let unit: string;
  const scope = (storeId: string) => ({ accountId: account, storeId, storeIds: [storeId] });
  const inA = <T>(run: () => Promise<T>) => runWithScope(scope(storeA), run);
  const inB = <T>(run: () => Promise<T>) => runWithScope(scope(storeB), run);
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await owner.query<T>(sql, params)).rows[0];
  const count = async (table: string) => (await one<{ n: number }>(`SELECT count(*)::int n FROM ${table}`)).n;

  /** Produto da loja A, da B ou compartilhado (`null`), com o saldo e o custo em cada loja informada. */
  const product = async (sku: string, name: string, stores: Record<string, { stock: number; cost: number }>, owned: "A" | "B" | null = "A", active = true) => {
    const ownerStore = owned === "A" ? storeA : owned === "B" ? storeB : null;
    const id = (await one<{ id: string }>("INSERT INTO products(sku,name,category_id,unit_id,cost_cents,sale_price_cents,max_discount_bps,account_id,store_id,active) VALUES ($1,$2,$3,$4,100,900,0,$5,$6,$7) RETURNING id",
      [sku, name, category, unit, account, ownerStore, active])).id;
    for (const [store, level] of Object.entries(stores)) await owner.query("INSERT INTO product_stock(product_id,store_id,quantity,cost_cents) VALUES ($1,$2,$3,$4)", [id, store === "A" ? storeA : storeB, level.stock, level.cost]);
    return id;
  };
  const stockOf = async (id: string, store: string) => (await one<{ quantity: number }>("SELECT quantity FROM product_stock WHERE product_id=$1 AND store_id=$2", [id, store])).quantity;
  const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: { code?: string; message: string }) => error);

  beforeAll(async () => {
    if (!url || !new URL(url).pathname.toLowerCase().includes("test")) throw new Error("TEST_DATABASE_URL deve apontar para um banco com 'test' no nome.");
    owner = new pg.Client({ connectionString: url });
    await owner.connect();
    execFileSync(process.execPath, [path.resolve("scripts/create-app-role.mjs")], { env: { ...process.env, DATABASE_URL: url!, APP_DB_ROLE: role, APP_DB_PASSWORD: password }, stdio: "pipe" });
    const target = new URL(url); target.username = role; target.password = password;
    process.env.DATABASE_URL = url;
    process.env.APP_DATABASE_URL = target.toString();
    ({ pool } = await import("@/db"));
    ({ runWithScope } = await import("@/db/scope"));
    prizes = await import("@/modules/prizes/service");
    scan = await import("@/modules/sales/scan");
  }, 120_000);
  afterAll(async () => {
    await pool?.end();
    await owner?.query(`DROP OWNED BY ${role}`).catch(() => undefined);
    await owner?.query(`DROP ROLE IF EXISTS ${role}`);
    await owner?.end();
  });

  beforeEach(async () => {
    await resetTenancy(owner);
    account = (await one<{ id: string }>("SELECT id FROM accounts")).id;
    storeA = (await one<{ id: string }>("SELECT id FROM stores")).id;
    storeB = (await one<{ id: string }>("INSERT INTO stores (account_id,name) VALUES ($1,'Loja B') RETURNING id", [account])).id;
    adminId = (await one<{ id: string }>("INSERT INTO users(name,email,password_hash,role,account_id,is_account_owner) VALUES ('Admin','admin@premio.test','x','ADMIN',$1,true) RETURNING id", [account])).id;
    category = (await one<{ id: string }>("INSERT INTO categories(name,account_id) VALUES ('Prêmios',$1) RETURNING id", [account])).id;
    unit = (await one<{ id: string }>("INSERT INTO units(code,name) VALUES ('UN','Unidade') ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id")).id;
  });

  it("baixa o estoque, registra a movimentação, o histórico e a auditoria, e não cria venda nem financeiro", async () => {
    const cola = await product("COLA", "Coca-Cola 2L", { A: { stock: 10, cost: 300 } });
    const booster = await product("BOOST", "Booster Pokémon", { A: { stock: 4, cost: 1200 } });
    // o mesmo produto lido duas vezes vira uma linha só
    const result = await inA(() => prizes.createPrizeAward({ reason: "  Torneio de sábado  ", items: [{ productId: cola, quantity: 2 }, { productId: booster, quantity: 1 }, { productId: cola, quantity: 1 }] }, adminId));

    expect(result).toMatchObject({ totalQuantity: 4, totalCostCents: 3 * 300 + 1200 });
    expect(result.lines).toEqual([
      { productId: booster, name: "Booster Pokémon", sku: "BOOST", quantity: 1, unitCostCents: 1200 },
      { productId: cola, name: "Coca-Cola 2L", sku: "COLA", quantity: 3, unitCostCents: 300 },
    ]);
    expect(await stockOf(cola, storeA)).toBe(7);
    expect(await stockOf(booster, storeA)).toBe(3);

    const movements = (await owner.query("SELECT product_id,type,quantity_delta,previous_quantity,new_quantity,notes,user_id,prize_award_id,store_id FROM stock_movements WHERE type='PRIZE' ORDER BY quantity_delta")).rows;
    expect(movements).toEqual([
      { product_id: cola, type: "PRIZE", quantity_delta: -3, previous_quantity: 10, new_quantity: 7, notes: "Premiação: Torneio de sábado", user_id: adminId, prize_award_id: result.id, store_id: storeA },
      { product_id: booster, type: "PRIZE", quantity_delta: -1, previous_quantity: 4, new_quantity: 3, notes: "Premiação: Torneio de sábado", user_id: adminId, prize_award_id: result.id, store_id: storeA },
    ]);
    expect((await owner.query("SELECT product_name,quantity,unit_cost_cents FROM prize_award_items ORDER BY product_name")).rows).toEqual([
      { product_name: "Booster Pokémon", quantity: 1, unit_cost_cents: 1200 }, { product_name: "Coca-Cola 2L", quantity: 3, unit_cost_cents: 300 },
    ]);
    expect(await one("SELECT action,entity_type FROM audit_logs WHERE action='PRIZE_AWARD'")).toEqual({ action: "PRIZE_AWARD", entity_type: "prize_award" });

    // não é venda: nada de pagamento, conta a receber ou crédito de jogador
    for (const table of ["sales", "sale_items", "payments", "financial_accounts", "financial_installments", "financial_settlements", "player_credit_movements", "cash_movements"]) expect(await count(table), table).toBe(0);

    // histórico e resumo da loja
    const history = await inA(() => prizes.listPrizeAwards());
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ reason: "Torneio de sábado", user_name: "Admin", total_quantity: 4, total_cost_cents: 2100 });
    expect(history[0].items).toEqual([{ name: "Booster Pokémon", quantity: 1, unitCostCents: 1200 }, { name: "Coca-Cola 2L", quantity: 3, unitCostCents: 300 }]);
    expect(await inA(() => prizes.prizeSummary())).toEqual({ awards: 1, units: 4, costCents: 2100 });
  });

  it("recusa e não muda nada quando falta estoque de qualquer produto", async () => {
    const a = await product("A", "Produto A", { A: { stock: 2, cost: 100 } });
    const b = await product("B", "Produto B", { A: { stock: 5, cost: 100 } });
    const c = await product("C", "Produto C", { A: { stock: 0, cost: 100 } });
    const error = await failure(inA(() => prizes.createPrizeAward({ reason: "Sorteio de fim de ano", items: [{ productId: a, quantity: 3 }, { productId: b, quantity: 1 }, { productId: c, quantity: 1 }] }, adminId)));
    expect(error).toMatchObject({ code: "INSUFFICIENT_STOCK", message: expect.stringMatching(/Produto A \(há 2, pediu 3\); Produto C \(há 0, pediu 1\)/) });
    expect(await stockOf(a, storeA)).toBe(2);
    expect(await stockOf(b, storeA)).toBe(5); // o que tinha estoque suficiente também não foi baixado
    for (const table of ["prize_awards", "prize_award_items"]) expect(await count(table), table).toBe(0);
    expect((await one<{ n: number }>("SELECT count(*)::int n FROM stock_movements WHERE type='PRIZE'")).n).toBe(0);
    expect(await count("audit_logs")).toBe(0);
  });

  it("dá para levar tudo o que tem em estoque, e o saldo fica em zero", async () => {
    const only = await product("ULTIMO", "Último da prateleira", { A: { stock: 3, cost: 250 } });
    await inA(() => prizes.createPrizeAward({ reason: "Premiação do campeão", items: [{ productId: only, quantity: 3 }] }, adminId));
    expect(await stockOf(only, storeA)).toBe(0);
  });

  it("valida o pedido: motivo, produtos e quantidades", async () => {
    const cola = await product("COLA", "Coca-Cola", { A: { stock: 10, cost: 300 } });
    const send = (input: unknown) => failure(inA(() => prizes.createPrizeAward(input, adminId)));
    expect((await send({ reason: "abc", items: [{ productId: cola, quantity: 1 }] }))?.message).toMatch(/pelo menos 5 letras/);
    expect((await send({ reason: "Torneio de sábado", items: [] }))?.message).toMatch(/ao menos um produto/);
    expect((await send({ reason: "Torneio de sábado", items: [{ productId: cola, quantity: 0 }] }))?.message).toMatch(/mínima é 1/);
    expect((await send({ reason: "Torneio de sábado", items: [{ productId: cola, quantity: 1.5 }] }))).not.toBeNull();
    expect((await send({ reason: "Torneio de sábado", items: [{ productId: "não-é-uuid", quantity: 1 }] }))).not.toBeNull();
    expect(await stockOf(cola, storeA)).toBe(10);
    expect(await count("prize_awards")).toBe(0);
  });

  it("vale só para a loja ativa: não baixa de outra loja e um produto compartilhado baixa só o saldo dela", async () => {
    const onlyB = await product("SO-B", "Só da loja B", { B: { stock: 5, cost: 100 } }, "B");
    expect((await failure(inA(() => prizes.createPrizeAward({ reason: "Torneio de sábado", items: [{ productId: onlyB, quantity: 1 }] }, adminId))))).toMatchObject({ code: "PRODUCT_NOT_FOUND" });
    expect(await stockOf(onlyB, storeB)).toBe(5);

    const shared = await product("COMUM", "Produto compartilhado", { A: { stock: 6, cost: 200 }, B: { stock: 9, cost: 400 } }, null);
    await inA(() => prizes.createPrizeAward({ reason: "Torneio de sábado", items: [{ productId: shared, quantity: 2 }] }, adminId));
    expect(await stockOf(shared, storeA)).toBe(4);
    expect(await stockOf(shared, storeB)).toBe(9);
    // o custo é o da loja que entregou, não o da outra
    expect((await one<{ unit_cost_cents: number }>("SELECT unit_cost_cents FROM prize_award_items")).unit_cost_cents).toBe(200);
  });

  it("o histórico é por loja: uma loja não vê a premiação da outra", async () => {
    const cola = await product("COLA", "Coca-Cola", { A: { stock: 10, cost: 300 } });
    await inA(() => prizes.createPrizeAward({ reason: "Torneio de sábado", items: [{ productId: cola, quantity: 1 }] }, adminId));
    expect(await inA(() => prizes.listPrizeAwards())).toHaveLength(1);
    expect(await inB(() => prizes.listPrizeAwards())).toEqual([]);
    expect(await inB(() => prizes.prizeSummary())).toEqual({ awards: 0, units: 0, costCents: 0 });
    // sem escopo nenhum, as tabelas de loja não mostram nada (falha fechada)
    expect((await pool.query("SELECT 1 FROM prize_awards")).rowCount).toBe(0);
  });

  it("na visão de todas as lojas não há de onde baixar: recusa", async () => {
    const cola = await product("COLA", "Coca-Cola", { A: { stock: 10, cost: 300 } });
    const all = { accountId: account, storeId: null, storeIds: [storeA, storeB] };
    expect(await failure(runWithScope(all, () => prizes.createPrizeAward({ reason: "Torneio de sábado", items: [{ productId: cola, quantity: 1 }] }, adminId)))).not.toBeNull();
    expect(await stockOf(cola, storeA)).toBe(10);
  });

  it("o banco recusa ligar a premiação a dados de outra loja", async () => {
    const cola = await product("COLA", "Coca-Cola", { A: { stock: 10, cost: 300 } });
    const onlyB = await product("SO-B", "Só da loja B", { B: { stock: 5, cost: 100 } }, "B");
    const award = (await one<{ id: string }>("INSERT INTO prize_awards(store_id,reason,created_by_id) VALUES ($1,'Torneio de sábado',$2) RETURNING id", [storeA, adminId])).id;
    await expect(owner.query("INSERT INTO prize_award_items(store_id,award_id,product_id,product_name,quantity,unit_cost_cents) VALUES ($1,$2,$3,'x',1,1)", [storeA, award, onlyB])).rejects.toThrow(/de outra loja/);
    await expect(owner.query("INSERT INTO prize_award_items(store_id,award_id,product_id,product_name,quantity,unit_cost_cents) VALUES ($1,$2,$3,'x',1,1)", [storeB, award, cola])).rejects.toThrow(/de outra loja/);
    await expect(owner.query("INSERT INTO stock_movements(store_id,product_id,type,quantity_delta,previous_quantity,new_quantity,prize_award_id) VALUES ($1,$2,'PRIZE',-1,10,9,$3)", [storeB, cola, award])).rejects.toThrow(/de outra loja/);
  });

  it("a tela acha o produto pelo código de barras ou SKU, inclusive inativo (que pode ser premiado)", async () => {
    const parado = await product("PARADO", "Produto parado", { A: { stock: 2, cost: 100 } }, "A", false);
    await owner.query("UPDATE products SET barcode='7890000000017' WHERE id=$1", [parado]);
    expect(await inA(() => scan.lookupProduct("7890000000017"))).toMatchObject({ id: parado, active: false, stockQuantity: 2 });
    expect(await inA(() => scan.lookupProduct("parado"))).toMatchObject({ id: parado });
    expect(await inA(() => scan.lookupProduct("0000000000000"))).toBeUndefined();
    expect(await inB(() => scan.lookupProduct("7890000000017"))).toBeUndefined();
  });
});
