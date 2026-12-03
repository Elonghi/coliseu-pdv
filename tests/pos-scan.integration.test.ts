import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { resetTenancy } from "./fixtures/tenancy";

const url = process.env.TEST_DATABASE_URL;
const suite = describe.runIf(Boolean(url));

suite("leitura no caixa e vínculo de código de barras", () => {
  let pool: typeof import("@/db").pool;
  let runWithScope: typeof import("@/db/scope").runWithScope;
  let catalog: typeof import("@/modules/catalog/service");
  let comandas: typeof import("@/modules/comandas/service");
  let tokens: typeof import("@/modules/comandas/token");
  let resolveScan: typeof import("@/modules/sales/scan").resolveScan;
  let account: string; let lojaA: string; let lojaB: string; let userId: string; let category: string; let unit: string;
  const scope = (storeId: string) => ({ accountId: account, storeId, storeIds: [storeId] });
  const inA = <T>(run: () => Promise<T>) => runWithScope(scope(lojaA), run);
  const inB = <T>(run: () => Promise<T>) => runWithScope(scope(lojaB), run);
  const read = (code: string) => inA(() => resolveScan(code, { canViewComandas: true }));

  const input = (sku: string, barcode: string | null = null) => ({ sku, barcode, name: `Produto ${sku}`, categoryId: category, unitId: unit, costCents: 100, salePriceCents: 500, maxDiscountBps: 0, minimumStock: 0 });
  const create = (storeId: string, sku: string, barcode: string | null = null, stock = 5) => runWithScope(scope(storeId), () => catalog.createProduct(input(sku, barcode), stock, userId));
  const barcodeOf = async (id: string) => (await pool.query<{ barcode: string | null }>("SELECT barcode FROM products WHERE id=$1", [id])).rows[0].barcode;

  beforeAll(async () => {
    if (!url || !new URL(url).pathname.toLowerCase().includes("test")) throw new Error("TEST_DATABASE_URL deve apontar para um banco com 'test' no nome.");
    process.env.DATABASE_URL = url;
    delete process.env.APP_DATABASE_URL;
    process.env.COMANDA_LINK_SECRET = "segredo-de-teste-das-comandas-0123456789abcdef";
    ({ pool } = await import("@/db"));
    ({ runWithScope } = await import("@/db/scope"));
    catalog = await import("@/modules/catalog/service");
    comandas = await import("@/modules/comandas/service");
    tokens = await import("@/modules/comandas/token");
    ({ resolveScan } = await import("@/modules/sales/scan"));
  });
  afterAll(async () => { await pool?.end(); });
  beforeEach(async () => {
    await resetTenancy(pool);
    account = (await pool.query<{ id: string }>("SELECT id FROM accounts")).rows[0].id;
    lojaA = (await pool.query<{ id: string }>("SELECT id FROM stores")).rows[0].id;
    lojaB = (await pool.query<{ id: string }>("INSERT INTO stores (account_id,name) VALUES ($1,'Loja B') RETURNING id", [account])).rows[0].id;
    userId = (await pool.query<{ id: string }>("INSERT INTO users(name,email,password_hash,role,account_id) VALUES ('Admin','admin@leitura.test','x','ADMIN',$1) RETURNING id", [account])).rows[0].id;
    category = (await pool.query<{ id: string }>("INSERT INTO categories(name,account_id) VALUES ('Bebidas',$1) RETURNING id", [account])).rows[0].id;
    unit = (await pool.query<{ id: string }>("INSERT INTO units(code,name) VALUES ('UN','Unidade') ON CONFLICT (code) DO UPDATE SET name=EXCLUDED.name RETURNING id")).rows[0].id;
  });

  it("acha o produto pelo código de barras ou pelo SKU exatos, só na loja ativa", async () => {
    const id = await create(lojaA, "COCA-1", "7894900011517", 3);
    expect(await read("7894900011517")).toMatchObject({ type: "product", product: { id, name: "Produto COCA-1", stockQuantity: 3, salePriceCents: 500, unitCode: "UN" } });
    expect(await read("coca-1")).toMatchObject({ type: "product", product: { id } });
    // código parcial não casa: a pistola nunca lança "um parecido"
    expect(await read("789490001151")).toMatchObject({ type: "not-found", message: expect.stringContaining("789490001151") });
    await create(lojaB, "SO-B", "7890000000017");
    expect((await read("7890000000017")).type).toBe("not-found");
  });

  it("diz por que um produto conhecido não pode ser vendido", async () => {
    await create(lojaA, "VAZIO", "7890000000024", 0);
    const inactive = await create(lojaA, "PARADO", "7890000000031");
    await pool.query("UPDATE products SET active=false WHERE id=$1", [inactive]);
    expect(await read("7890000000024")).toEqual({ type: "problem", message: "Produto VAZIO está sem estoque nesta loja." });
    expect(await read("7890000000031")).toEqual({ type: "problem", message: "Produto PARADO está inativo e não pode ser vendido." });
  });

  it("mostra a conta da comanda pelo cartão e pelo QR, somando itens repetidos e sem os cancelados", async () => {
    const beer = await create(lojaA, "CERVEJA", null, 20);
    const water = await create(lojaA, "AGUA", null, 20);
    await inA(() => comandas.createComandas({ from: 7, to: 8 }, userId));
    const [seven] = (await pool.query<{ id: string }>("SELECT id FROM comandas WHERE store_id=$1 ORDER BY number", [lojaA])).rows;
    expect(await read("CMD0007")).toMatchObject({ type: "comanda", comanda: { number: 7, session: null } });

    const { sessionId } = await inA(() => comandas.openComandaSession({ comandaId: seven.id, provisionalName: "Maria" }, userId));
    await inA(() => comandas.addCounterOrder(sessionId, [{ productId: beer, quantity: 2 }], userId));
    await inA(() => comandas.addCounterOrder(sessionId, [{ productId: beer, quantity: 1 }, { productId: water, quantity: 1 }], userId));
    const waterItem = (await pool.query<{ id: string }>("SELECT id FROM comanda_order_items WHERE product_id=$1", [water])).rows[0].id;
    await inA(() => comandas.cancelOrderItem(waterItem, "pedido errado", userId));

    const expected = { type: "comanda", comanda: { number: 7, session: { id: sessionId, playerName: "Maria", totalCents: 1500, items: [{ name: "Produto CERVEJA", quantity: 3, unitPriceCents: 500 }] } } };
    expect(await read("cmd7")).toMatchObject(expected);
    const link = `https://pdv.exemplo.com.br/pedidos/${tokens.signComandaToken(seven.id, 1)}`;
    expect(await read(link)).toMatchObject(expected);
    expect(await read(link.replace(/:/g, "Ç").replace(/\//g, ";"))).toMatchObject(expected);

    // QR trocado deixa de valer; o cartão de outra loja não é desta
    await inA(() => comandas.rotateComandaQr(seven.id, userId));
    expect(await read(link)).toMatchObject({ type: "problem", message: expect.stringContaining("não vale mais") });
    expect(await inB(() => resolveScan(link, { canViewComandas: true }))).toMatchObject({ type: "problem", message: expect.stringContaining("não é de uma comanda desta loja") });
    expect(await inB(() => resolveScan("CMD0007", { canViewComandas: true }))).toEqual({ type: "problem", message: "Não existe a comanda 7 nesta loja." });
    await expect(inA(() => resolveScan("CMD0007", { canViewComandas: false }))).rejects.toThrow(/permissão para ver comandas/);
  });

  it("lê o cartão só com o número em quatro dígitos (0010, 0100); sem comanda com esse número, segue como produto", async () => {
    await inA(() => comandas.createComandas({ from: 10, to: 11 }, userId));
    await inA(() => comandas.createComandas({ from: 100, to: 101 }, userId));
    for (const [typed, number] of [["0010", 10], ["0011", 11], ["0100", 100], ["0101", 101]] as const) {
      expect(await read(typed), typed).toMatchObject({ type: "comanda", comanda: { number, session: null } });
    }

    // comanda aberta: mostra a conta, igual ao CMD0010
    const beer = await create(lojaA, "CERVEJA", null, 20);
    const ten = (await pool.query<{ id: string }>("SELECT id FROM comandas WHERE number=10 AND store_id=$1", [lojaA])).rows[0].id;
    const { sessionId } = await inA(() => comandas.openComandaSession({ comandaId: ten, provisionalName: "Maria" }, userId));
    await inA(() => comandas.addCounterOrder(sessionId, [{ productId: beer, quantity: 2 }], userId));
    const expected = { type: "comanda", comanda: { number: 10, session: { id: sessionId, playerName: "Maria", totalCents: 1000 } } };
    expect(await read("0010")).toMatchObject(expected);
    expect(await read("CMD0010")).toMatchObject(expected);

    // sem comanda com o número e sem produto: diz o que procurou, sem erro
    expect(await read("0020")).toEqual({ type: "not-found", message: expect.stringContaining("comanda 20") });
    // a comanda é da loja: na outra loja o cartão 0010 não existe
    expect(await inB(() => resolveScan("0010", { canViewComandas: true }))).toMatchObject({ type: "not-found" });
    // sem permissão de ver comandas não dá erro (pode ser produto), só não mostra a comanda
    expect(await inA(() => resolveScan("0010", { canViewComandas: false }))).toMatchObject({ type: "not-found", message: expect.stringContaining("0010") });

    // código curto de produto continua achando o produto quando não há comanda com esse número...
    const sku = await create(lojaA, "1234", null, 4);
    const short = await create(lojaA, "CURTO", "0500", 4);
    expect(await read("1234")).toMatchObject({ type: "product", product: { id: sku } });
    expect(await read("0500")).toMatchObject({ type: "product", product: { id: short } });
    // ...e a comanda vale primeiro quando existe (o inverso lançaria um produto na venda sem ninguém notar)
    await inA(() => comandas.createComandas({ from: 500, to: 500 }, userId));
    expect(await read("0500")).toMatchObject({ type: "comanda", comanda: { number: 500 } });
  });

  it("vincula, troca e desvincula o código, guardando a auditoria", async () => {
    const id = await create(lojaA, "SEM-CODIGO");
    expect(await inA(() => catalog.setProductBarcode(id, " 7 894900 011517 ", userId))).toMatchObject({ barcode: "7894900011517" });
    expect(await barcodeOf(id)).toBe("7894900011517");
    expect((await read("7894900011517")).type).toBe("product");
    expect(await inA(() => catalog.setProductBarcode(id, "", userId))).toMatchObject({ barcode: null });
    expect(await barcodeOf(id)).toBeNull();
    const actions = (await pool.query<{ action: string }>("SELECT action FROM audit_logs WHERE entity_id=$1 AND action LIKE 'BARCODE%' ORDER BY created_at,id", [id])).rows.map((row) => row.action);
    expect(actions).toEqual(["BARCODE_LINK", "BARCODE_UNLINK"]);
  });

  it("recusa código repetido no mesmo catálogo dizendo em qual produto está; outra loja pode ter o mesmo", async () => {
    await create(lojaA, "DONO", "7890000000048");
    const other = await create(lojaA, "OUTRO");
    const message = /7890000000048 já está no produto “Produto DONO” \(SKU DONO\)/;
    await expect(inA(() => catalog.setProductBarcode(other, "7890000000048", userId))).rejects.toThrow(message);
    await expect(inA(() => catalog.checkNewBarcode("7890000000048"))).rejects.toThrow(message);
    await expect(inA(() => catalog.createProduct(input("NOVO", "7890000000048"), 0, userId))).rejects.toThrow(message);
    await expect(inA(() => catalog.updateProduct(other, input("OUTRO", "7890000000048"), userId))).rejects.toThrow(message);
    await expect(inA(() => catalog.setProductBarcode(other, "CMD0003", userId))).rejects.toThrow(/comanda/);
    expect(await barcodeOf(other)).toBeNull();

    // salvar o próprio produto com o código que já é dele não é repetição
    const owner = (await pool.query<{ id: string }>("SELECT id FROM products WHERE sku='DONO'")).rows[0].id;
    await inA(() => catalog.updateProduct(owner, input("DONO", "7890000000048"), userId));

    expect(await inB(() => catalog.checkNewBarcode("7890000000048"))).toBe("7890000000048");
    await create(lojaB, "DA-B", "7890000000048");
    // um produto compartilhado não pode repetir o código de loja nenhuma
    const shared = (await pool.query<{ id: string }>("INSERT INTO products(sku,name,category_id,unit_id,cost_cents,sale_price_cents,account_id,store_id) VALUES ('COMUM','Comum',$1,$2,1,2,$3,NULL) RETURNING id", [category, unit, account])).rows[0].id;
    await expect(inA(() => catalog.setProductBarcode(shared, "7890000000048", userId))).rejects.toThrow(/já está no produto/);
  });
});
