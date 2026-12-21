import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetTenancy } from "./fixtures/tenancy";

const url = process.env.TEST_DATABASE_URL;
const suite = describe.runIf(Boolean(url));

suite("preço em lote e exclusão de cadastro provisório", () => {
  let pool: typeof import("@/db").pool;
  let bulkUpdateProducts: typeof import("@/modules/catalog/service").bulkUpdateProducts;
  let deleteProvisionalPlayer: typeof import("@/modules/players/service").deleteProvisionalPlayer;
  let userId: string; let category: string; let unit: string;
  const one = async <T extends object>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows[0] as T;

  beforeAll(async () => {
    if (!url || !new URL(url).pathname.toLowerCase().includes("test")) throw new Error("TEST_DATABASE_URL deve apontar para um banco com 'test' no nome.");
    process.env.DATABASE_URL = url;
    ({ pool } = await import("@/db"));
    ({ bulkUpdateProducts } = await import("@/modules/catalog/service"));
    ({ deleteProvisionalPlayer } = await import("@/modules/players/service"));
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    await resetTenancy(pool);
    await pool.query("TRUNCATE audit_logs,users RESTART IDENTITY CASCADE");
    userId = (await one<{ id: string }>("INSERT INTO users(name,email,password_hash,role) VALUES ('Admin','a@lote.test','x','ADMIN') RETURNING id")).id;
    category = (await one<{ id: string }>("INSERT INTO categories(name) VALUES ('Geral') RETURNING id")).id;
    unit = (await one<{ id: string }>("INSERT INTO units(code,name) VALUES ('UN','Unidade') ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id")).id;
  });

  const product = async (sku: string, price: number, active = true) => (await one<{ id: string }>("INSERT INTO products(sku,name,category_id,unit_id,cost_cents,sale_price_cents,active) VALUES ($1,$2,$3,$4,100,$5,$6) RETURNING id", [sku, `Produto ${sku}`, category, unit, price, active])).id;

  it("aplica o mesmo preço e a situação aos produtos marcados e audita só o que mudou", async () => {
    const a = await product("A", 500); const b = await product("B", 900, false); const c = await product("C", 1200);
    const result = await bulkUpdateProducts([a, b, a], { salePriceCents: 1200, active: true }, userId);
    expect(result).toEqual({ selected: 2, changed: 2 });
    expect((await pool.query("SELECT sku,sale_price_cents,active FROM products ORDER BY sku")).rows).toEqual([
      { sku: "A", sale_price_cents: 1200, active: true }, { sku: "B", sale_price_cents: 1200, active: true }, { sku: "C", sale_price_cents: 1200, active: true }]);
    expect((await pool.query("SELECT entity_id,before,after FROM audit_logs WHERE action='PRODUCT_BULK_UPDATE' ORDER BY entity_id")).rowCount).toBe(2);
    expect(await bulkUpdateProducts([a, c], { salePriceCents: 1200 }, userId)).toEqual({ selected: 2, changed: 0 });
    // só a situação
    await bulkUpdateProducts([c], { active: false }, userId);
    expect(await one("SELECT sale_price_cents,active FROM products WHERE id=$1", [c])).toEqual({ sale_price_cents: 1200, active: false });
  });

  it("recusa seleção vazia, sem alteração, preço inválido e ativar sem preço, sem alterar nada", async () => {
    const a = await product("A", 500); const z = await product("Z", 0, false);
    await expect(bulkUpdateProducts([], { salePriceCents: 100 }, userId)).rejects.toThrow(/Selecione/);
    await expect(bulkUpdateProducts([a], {}, userId)).rejects.toThrow(/Informe o preço/);
    await expect(bulkUpdateProducts([a], { salePriceCents: -1 }, userId)).rejects.toThrow(/inválido/);
    await expect(bulkUpdateProducts([a, z], { salePriceCents: 800, active: undefined }, userId).then(() => bulkUpdateProducts([z], { active: true, salePriceCents: 0 }, userId))).rejects.toThrow(/para deixá-lo ativo/);
    await expect(bulkUpdateProducts([a, "00000000-0000-4000-8000-000000000000"], { salePriceCents: 300 }, userId)).rejects.toThrow(/não foram encontrados/);
    expect((await one<{ sale_price_cents: number }>("SELECT sale_price_cents FROM products WHERE id=$1", [a])).sale_price_cents).toBe(800); // só o primeiro, válido, valeu
  });

  describe("jogador provisório", () => {
    const comanda = async (n: number) => (await one<{ id: string }>("INSERT INTO comandas(number) VALUES ($1) RETURNING id", [n])).id;
    const player = async (name: string, provisional: boolean, balance = 0) => (await one<{ id: string }>("INSERT INTO players(name,provisional,credit_balance_cents) VALUES ($1,$2,$3) RETURNING id", [name, provisional, balance])).id;
    const session = async (comandaId: string, playerId: string, status: "OPEN" | "CANCELED") => (await one<{ id: string }>("INSERT INTO comanda_sessions(comanda_id,player_id,opened_by_id,status) VALUES ($1,$2,$3,$4) RETURNING id", [comandaId, playerId, userId, status])).id;

    it("exclui o provisório e mantém o histórico da comanda como 'Cliente excluído'", async () => {
      const p = await player("Fulano da comanda", true);
      const s = await session(await comanda(10), p, "CANCELED");
      expect(await deleteProvisionalPlayer(p, userId)).toEqual({ name: "Fulano da comanda", sessions: 1 });
      expect(await pool.query("SELECT 1 FROM players WHERE id=$1", [p]).then((r) => r.rowCount)).toBe(0);
      const kept = await one<{ name: string; active: boolean; provisional: boolean }>("SELECT pl.name,pl.active,pl.provisional FROM comanda_sessions s JOIN players pl ON pl.id=s.player_id WHERE s.id=$1", [s]);
      expect(kept).toEqual({ name: "Cliente excluído", active: false, provisional: false });
      expect((await one<{ before: { name: string } }>("SELECT before FROM audit_logs WHERE action='PLAYER_DELETE'")).before.name).toBe("Fulano da comanda");
      // o cadastro reservado é reaproveitado
      const p2 = await player("Outro", true);
      await session(await comanda(11), p2, "CANCELED");
      await deleteProvisionalPlayer(p2, userId);
      expect(await one("SELECT count(*)::int n FROM players WHERE name='Cliente excluído'")).toEqual({ n: 1 });
    });

    it("recusa jogador completo, comanda aberta, saldo e conta financeira", async () => {
      const full = await player("Completo", false);
      await expect(deleteProvisionalPlayer(full, userId)).rejects.toMatchObject({ code: "PLAYER_NOT_PROVISIONAL" });
      const open = await player("Na mesa", true);
      await session(await comanda(20), open, "OPEN");
      await expect(deleteProvisionalPlayer(open, userId)).rejects.toMatchObject({ code: "PLAYER_OPEN_COMANDA" });
      await expect(deleteProvisionalPlayer(await player("Com saldo", true, 500), userId)).rejects.toMatchObject({ code: "PLAYER_HAS_BALANCE" });
      const owes = await player("Com conta", true);
      await pool.query("INSERT INTO financial_accounts(type,description,counterparty_name,player_id,issue_date,total_cents) VALUES ('RECEIVABLE','x','Com conta',$1,current_date,100)", [owes]);
      await expect(deleteProvisionalPlayer(owes, userId)).rejects.toMatchObject({ code: "PLAYER_HAS_FINANCE" });
      await expect(deleteProvisionalPlayer("00000000-0000-4000-8000-000000000000", userId)).rejects.toThrow(/não encontrado/);
      expect(await one("SELECT count(*)::int n FROM players WHERE name IN ('Completo','Na mesa','Com saldo','Com conta')")).toEqual({ n: 4 });
    });
  });
});
