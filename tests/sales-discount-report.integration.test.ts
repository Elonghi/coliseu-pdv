import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetTenancy } from "./fixtures/tenancy";

const url = process.env.TEST_DATABASE_URL;
const suite = describe.runIf(Boolean(url));
const role = "coliseu_discount_test";

/* Desconto em dinheiro e desconto forçado no PDV, e o relatório de produtos vendidos (lucro e margem).
 * O app fala com o banco pelo papel sem privilégio: as travas por loja valem de verdade. */
suite("PDV: desconto em dinheiro, desconto forçado e produtos vendidos", () => {
  let owner: pg.Client;
  const password = randomBytes(27).toString("base64url");
  let pool: typeof import("@/db").pool;
  let runWithScope: typeof import("@/db/scope").runWithScope;
  let sales: typeof import("@/modules/sales/service");
  let report: typeof import("@/modules/sales/report");
  let account: string; let storeA: string; let adminId: string; let operatorId: string;
  let limited: string; // produto com desconto máximo de 10%, custo 600, preço 1000
  let fixed: string;   // produto sem desconto cadastrado, custo 1500, preço 2000
  const inA = <T>(run: () => Promise<T>) => runWithScope({ accountId: account, storeId: storeA, storeIds: [storeA] }, run);
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await owner.query<T>(sql, params)).rows[0];
  const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: { code?: string; message: string }) => error);
  const pix = (cents: number) => [{ methodCode: "PIX", amountAppliedCents: cents }];
  const sell = (items: Parameters<typeof sales.createSale>[0]["items"], total: number, by = operatorId) => inA(() => sales.createSale({ items, payments: pix(total) }, by));
  const lineOf = async (saleId: number, productId: string) => one<{ discount_cents: number; discount_bps: number; total_cents: number; discount_forced: boolean }>("SELECT discount_cents,discount_bps,total_cents,discount_forced FROM sale_items WHERE sale_id=$1 AND product_id=$2", [saleId, productId]);
  const forcedAudits = async () => (await owner.query("SELECT user_id,entity_id,after FROM audit_logs WHERE action='SALE_DISCOUNT_FORCED' ORDER BY created_at")).rows;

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
    sales = await import("@/modules/sales/service");
    report = await import("@/modules/sales/report");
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
    adminId = (await one<{ id: string }>("INSERT INTO users(name,email,password_hash,role,account_id,is_account_owner) VALUES ('Admin','admin@desc.test','x','ADMIN',$1,true) RETURNING id", [account])).id;
    operatorId = (await one<{ id: string }>("INSERT INTO users(name,email,password_hash,role,account_id) VALUES ('Operador','op@desc.test','x','OPERATOR',$1) RETURNING id", [account])).id;
    await owner.query("INSERT INTO payment_methods(code,name,sort_order) VALUES ('PIX','PIX',1) ON CONFLICT (code) DO NOTHING");
    await owner.query("INSERT INTO store_payment_methods(store_id,code) VALUES ($1,'PIX') ON CONFLICT DO NOTHING", [storeA]);
    const category = (await one<{ id: string }>("INSERT INTO categories(name,account_id) VALUES ('Geral',$1) RETURNING id", [account])).id;
    const unit = (await one<{ id: string }>("INSERT INTO units(code,name) VALUES ('UN','Unidade') ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id")).id;
    const make = async (sku: string, name: string, cost: number, price: number, maxBps: number) => {
      const id = (await one<{ id: string }>("INSERT INTO products(sku,name,category_id,unit_id,cost_cents,sale_price_cents,max_discount_bps,account_id,store_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id", [sku, name, category, unit, cost, price, maxBps, account, storeA])).id;
      await owner.query("INSERT INTO product_stock(product_id,store_id,quantity,cost_cents) VALUES ($1,$2,100,$3)", [id, storeA, cost]);
      return id;
    };
    limited = await make("LIM", "Booster com limite", 600, 1000, 1000);
    fixed = await make("FIX", "Caixa sem desconto", 1500, 2000, 0);
  });

  it("aceita desconto em dinheiro dentro do limite sem marcar como forçado", async () => {
    // 2 × 10,00 = 20,00; limite de 10% = 2,00; desconto de 1,50 (7,5%)
    const sale = await sell([{ productId: limited, quantity: 2, discountCents: 150 }], 1850);
    expect(sale.totalCents).toBe(1850);
    expect(await lineOf(sale.id, limited)).toEqual({ discount_cents: 150, discount_bps: 750, total_cents: 1850, discount_forced: false });
    expect(await forcedAudits()).toEqual([]);
    expect((await one<{ discount_cents: number; total_cents: number }>("SELECT discount_cents,total_cents FROM sales WHERE id=$1", [sale.id]))).toEqual({ discount_cents: 150, total_cents: 1850 });
  });

  it("produto sem desconto cadastrado: recusa sem confirmar e aceita forçando, registrando na auditoria", async () => {
    const refused = await failure(sell([{ productId: fixed, quantity: 1, discountCents: 300 }], 1700));
    expect(refused).toMatchObject({ code: "DISCOUNT_LIMIT" });
    expect(refused?.message).toContain("desconto forçado");
    expect(await one("SELECT count(*)::int n FROM sales")).toEqual({ n: 0 });

    const sale = await sell([{ productId: fixed, quantity: 1, discountCents: 300, forceDiscount: true }], 1700);
    expect(sale.totalCents).toBe(1700);
    expect(await lineOf(sale.id, fixed)).toEqual({ discount_cents: 300, discount_bps: 1500, total_cents: 1700, discount_forced: true });
    const audits = await forcedAudits();
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ user_id: operatorId, entity_id: String(sale.id), after: {
      productId: fixed, productName: "Caixa sem desconto", sku: "FIX", quantity: 1, grossCents: 2000, discountCents: 300, discountBps: 1500, maxDiscountBps: 0, allowedDiscountCents: 0, informedBy: "CASH",
    } });
  });

  it("forçar em porcentagem também vale e fica registrado; sem confirmar continua recusado", async () => {
    expect(await failure(sell([{ productId: limited, quantity: 1, discountBasisPoints: 2500 }], 750))).toMatchObject({ code: "DISCOUNT_LIMIT" });
    const sale = await sell([{ productId: limited, quantity: 1, discountBasisPoints: 2500, forceDiscount: true }], 750);
    expect(await lineOf(sale.id, limited)).toEqual({ discount_cents: 250, discount_bps: 2500, total_cents: 750, discount_forced: true });
    expect((await forcedAudits())[0].after).toMatchObject({ informedBy: "PERCENT", maxDiscountBps: 1000, allowedDiscountCents: 100, discountCents: 250 });
  });

  it("marcar 'forçar' sem passar do limite não cria registro de desconto forçado", async () => {
    const sale = await sell([{ productId: limited, quantity: 1, discountCents: 100, forceDiscount: true }], 900);
    expect((await lineOf(sale.id, limited)).discount_forced).toBe(false);
    expect(await forcedAudits()).toEqual([]);
  });

  it("recusa desconto em dinheiro maior que o valor do item e venda com total zerado", async () => {
    expect(await failure(sell([{ productId: limited, quantity: 1, discountCents: 1001, forceDiscount: true }], 1))).toMatchObject({ code: "DISCOUNT_TOO_HIGH" });
    expect(await failure(sell([{ productId: limited, quantity: 1, discountCents: 1000, forceDiscount: true }], 1))).toMatchObject({ code: "INVALID_TOTAL" });
    expect(await one("SELECT count(*)::int n FROM sales")).toEqual({ n: 0 });
    expect(await forcedAudits()).toEqual([]);
  });

  it("um desconto em dinheiro em um item e porcentagem em outro somam no total da venda", async () => {
    const sale = await sell([
      { productId: limited, quantity: 1, discountBasisPoints: 500 },
      { productId: fixed, quantity: 1, discountCents: 200, forceDiscount: true },
    ], 950 + 1800);
    expect(sale).toMatchObject({ subtotalCents: 3000, discountCents: 250, totalCents: 2750 });
  });

  describe("produtos vendidos", () => {
    const all = (extra: Partial<Parameters<typeof report.listSoldProducts>[0]> = {}) => inA(() => report.listSoldProducts({ where: [], values: [], page: 1, perPage: 50, ...extra }));

    const makeSales = async () => {
      await sell([{ productId: limited, quantity: 2 }], 2000);                                                              // receita 2000, custo 1200
      await sell([{ productId: limited, quantity: 1, discountCents: 100 }], 900);                                           // receita 900, custo 600
      await sell([{ productId: fixed, quantity: 1, discountCents: 500, forceDiscount: true }], 1500, adminId);              // receita 1500, custo 1500 (lucro zero)
      const canceled = await sell([{ productId: fixed, quantity: 3 }], 6000);
      await inA(() => sales.cancelSale(canceled.id, "Venda lançada por engano", adminId));
    };

    it("soma unidades, faturamento, custo, lucro e margem por produto, sem contar venda cancelada", async () => {
      await makeSales();
      const rows = await all();
      expect(rows.map((row) => ({ sku: row.sku, units: row.units, sales: row.sales, revenue: row.revenue_cents, cost: row.cost_cents, discount: row.discount_cents, profit: row.profit_cents, margin: row.margin_bps }))).toEqual([
        { sku: "LIM", units: 3, sales: 2, revenue: 2900, cost: 1800, discount: 100, profit: 1100, margin: 3793 },
        { sku: "FIX", units: 1, sales: 1, revenue: 1500, cost: 1500, discount: 500, profit: 0, margin: 0 },
      ]);
      expect(rows[0].total_count).toBe(2);
      expect(await inA(() => report.soldProductsSummary({ where: [], values: [] }))).toEqual({ products: 2, units: 4, revenue_cents: 4400, cost_cents: 3300, profit_cents: 1100, discount_cents: 600 });
    });

    it("ordena por mais vendidos, faturamento, lucro e margem", async () => {
      await makeSales();
      await sell([{ productId: fixed, quantity: 5 }], 10_000); // FIX passa a ter mais unidades e faturamento, com lucro 5 × 500 = 2500 + 0 = 2500
      expect((await all({ sort: "units" })).map((row) => row.sku)).toEqual(["FIX", "LIM"]);
      expect((await all({ sort: "revenue" })).map((row) => row.sku)).toEqual(["FIX", "LIM"]);
      expect((await all({ sort: "profit" })).map((row) => row.sku)).toEqual(["FIX", "LIM"]); // FIX 2500 > LIM 1100
      expect((await all({ sort: "margin" })).map((row) => row.sku)).toEqual(["LIM", "FIX"]); // LIM 37,9% > FIX 2500/11500 = 21,7%
    });

    it("filtra por produto (nome ou SKU), por operador e pagina", async () => {
      await makeSales();
      expect((await all({ search: "booster" })).map((row) => row.sku)).toEqual(["LIM"]);
      expect((await all({ search: "fix" })).map((row) => row.sku)).toEqual(["FIX"]);
      expect(await all({ search: "100%" })).toEqual([]);
      // só as vendas do operador (a venda do produto FIX foi feita pelo administrador)
      const own = report.salesFilter({ id: operatorId, role: "OPERATOR" }, {}, false);
      expect((await all(own)).map((row) => row.sku)).toEqual(["LIM"]);
      // período que não tem vendas
      const future = report.salesFilter({ id: adminId, role: "ADMIN" }, { from: "2099-01-01" }, false);
      expect(await all(future)).toEqual([]);
      const secondPage = await all({ page: 2, perPage: 1 });
      expect(secondPage.map((row) => row.sku)).toEqual(["FIX"]);
      expect(secondPage[0].total_count).toBe(2);
    });

    it("a margem fica vazia quando o produto não faturou nada", async () => {
      // o item sai de graça (100% forçado) junto com outro que paga a venda
      await sell([{ productId: limited, quantity: 1, discountBasisPoints: 10_000, forceDiscount: true }, { productId: fixed, quantity: 1 }], 2000);
      const free = (await all()).find((row) => row.sku === "LIM")!;
      expect(free).toMatchObject({ revenue_cents: 0, cost_cents: 600, profit_cents: -600, margin_bps: null });
    });
  });
});
