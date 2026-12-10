import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetTenancy } from "./fixtures/tenancy";

const url = process.env.TEST_DATABASE_URL;
const suite = describe.runIf(Boolean(url));
const role = "coliseu_menu_test";

/* Menu lateral por loja: o administrador esconde atalhos, cada loja com o seu menu. O app fala com o banco pelo papel sem
 * privilégio, então a trava por loja (RLS) vale de verdade. */
suite("menu lateral por loja", () => {
  let owner: pg.Client;
  const password = randomBytes(27).toString("base64url");
  let pool: typeof import("@/db").pool;
  let runWithScope: typeof import("@/db/scope").runWithScope;
  let menu: typeof import("@/modules/menu/service");
  let account: string; let storeA: string; let storeB: string; let adminId: string;
  const inA = <T>(run: () => Promise<T>) => runWithScope({ accountId: account, storeId: storeA, storeIds: [storeA] }, run);
  const inB = <T>(run: () => Promise<T>) => runWithScope({ accountId: account, storeId: storeB, storeIds: [storeB] }, run);
  const allStores = <T>(run: () => Promise<T>) => runWithScope({ accountId: account, storeId: null, storeIds: [storeA, storeB] }, run);
  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => (await owner.query<T>(sql, params)).rows[0];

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
    menu = await import("@/modules/menu/service");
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
    adminId = (await one<{ id: string }>("INSERT INTO users(name,email,password_hash,role,account_id,is_account_owner) VALUES ('Admin','admin@menu.test','x','ADMIN',$1,true) RETURNING id", [account])).id;
  });

  it("não deixa esconder o atalho do próprio menu nem a segurança da conta", () => {
    expect(menu.configurableHrefs.has("/admin/sales")).toBe(true);
    expect(menu.configurableHrefs.has("/admin/menu")).toBe(false);
    expect(menu.configurableHrefs.has("/security")).toBe(false);
  });

  it("guarda o que foi escondido, ignora o que não pode esconder e registra na auditoria", async () => {
    expect(await inA(() => menu.loadHiddenMenuItems(storeA))).toEqual([]);
    const hidden = await inA(() => menu.saveHiddenMenuItems(["/admin/printers", "/admin/labels", "/admin/printers", "/admin/menu", "/security", "/endereco/que-nao-existe"], adminId));
    expect(hidden).toBe(2);
    expect(await inA(() => menu.loadHiddenMenuItems(storeA))).toEqual(["/admin/labels", "/admin/printers"]);
    expect(await one("SELECT updated_by_id FROM store_menu_settings WHERE store_id=$1", [storeA])).toEqual({ updated_by_id: adminId });
    expect(await one("SELECT user_id,before,after FROM audit_logs WHERE action='MENU_SETTINGS_UPDATE'")).toEqual({ user_id: adminId, before: { hidden: [] }, after: { hidden: ["/admin/labels", "/admin/printers"] } });

    // mudar de ideia atualiza a mesma linha e guarda o antes e o depois
    expect(await inA(() => menu.saveHiddenMenuItems([], adminId))).toBe(0);
    expect(await inA(() => menu.loadHiddenMenuItems(storeA))).toEqual([]);
    expect(await one("SELECT count(*)::int n FROM store_menu_settings")).toEqual({ n: 1 });
    expect((await owner.query("SELECT before,after FROM audit_logs WHERE action='MENU_SETTINGS_UPDATE' ORDER BY created_at")).rows[1]).toEqual({ before: { hidden: ["/admin/labels", "/admin/printers"] }, after: { hidden: [] } });
  });

  it("cada loja tem o seu menu: o da loja A não aparece nem muda o da loja B", async () => {
    await inA(() => menu.saveHiddenMenuItems(["/admin/cash"], adminId));
    expect(await inB(() => menu.loadHiddenMenuItems(storeB))).toEqual([]);
    // a trava por loja não deixa nem pedir a linha da outra loja
    expect(await inB(() => menu.loadHiddenMenuItems(storeA))).toEqual([]);
    await inB(() => menu.saveHiddenMenuItems(["/admin/stock", "/admin/finance"], adminId));
    expect(await inA(() => menu.loadHiddenMenuItems(storeA))).toEqual(["/admin/cash"]);
    expect(await inB(() => menu.loadHiddenMenuItems(storeB))).toEqual(["/admin/finance", "/admin/stock"]);
  });

  it("na visão de todas as lojas não há loja para configurar: recusa em vez de misturar", async () => {
    await expect(allStores(() => menu.saveHiddenMenuItems(["/admin/cash"], adminId))).rejects.toMatchObject({ code: "STORE_REQUIRED" });
    expect(await one("SELECT count(*)::int n FROM store_menu_settings")).toEqual({ n: 0 });
    expect(await menu.loadHiddenMenuItems(null)).toEqual([]);
  });
});
