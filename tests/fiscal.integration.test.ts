import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { accessKey, eventSummaryXml, fullXml, summaryXml } from "./fixtures/fiscal";
import { resetTenancy } from "./fixtures/tenancy";

const url = process.env.TEST_DATABASE_URL;
const suite = describe.runIf(Boolean(url));

suite("sincronização fiscal com PostgreSQL", () => {
  let pool: typeof import("@/db").pool;
  let syncSefazDfe: typeof import("@/modules/fiscal/service").syncSefazDfe;
  let importFiscalXmlBatch: typeof import("@/modules/fiscal/service").importFiscalXmlBatch;
  let receiveFiscalInvoiceStock: typeof import("@/modules/fiscal/stock").receiveFiscalInvoiceStock;
  let receiveFiscalInvoiceItems: typeof import("@/modules/fiscal/stock").receiveFiscalInvoiceItems;
  let confirmFiscalLaunch: typeof import("@/modules/fiscal/launch").confirmFiscalLaunch;
  let dismissFiscalLaunch: typeof import("@/modules/fiscal/launch").dismissFiscalLaunch;
  let previewFiscalDuplicates: typeof import("@/modules/fiscal/launch").previewFiscalDuplicates;
  let previewFiscalItemProducts: typeof import("@/modules/fiscal/stock").previewFiscalItemProducts;
  const config = { enabled: true, environment: "HOMOLOGATION" as const, cnpj: "98765432000199", ufCode: 35, certificateBase64: "AA==", certificatePassword: "teste", endpoint: "https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx", intervalMinutes: 60, maxBatches: 20 };

  beforeAll(async () => {
    if (!url || !new URL(url).pathname.toLowerCase().includes("test")) throw new Error("TEST_DATABASE_URL deve apontar para um banco com 'test' no nome.");
    process.env.DATABASE_URL = url;
    ({ pool } = await import("@/db"));
    ({ syncSefazDfe, importFiscalXmlBatch } = await import("@/modules/fiscal/service"));
    ({ receiveFiscalInvoiceStock, receiveFiscalInvoiceItems, previewFiscalItemProducts } = await import("@/modules/fiscal/stock"));
    ({ confirmFiscalLaunch, dismissFiscalLaunch, previewFiscalDuplicates } = await import("@/modules/fiscal/launch"));
  });
  beforeEach(async () => { await resetTenancy(pool); await pool.query("TRUNCATE financial_settlements,financial_installments,financial_accounts,stock_movements,supplier_product_mappings,fiscal_invoice_events,fiscal_invoice_items,fiscal_invoices,fiscal_dfe_documents,fiscal_import_batches,sefaz_sync_states,products,categories,units CASCADE"); });
  afterAll(async () => { await pool?.end(); });

  const invoiceId = async () => (await pool.query<{ id: string }>("SELECT id FROM fiscal_invoices ORDER BY number LIMIT 1")).rows[0].id;
  const actor = async (name = "Conferente") => {
    const user = (await pool.query<{ id: string }>("INSERT INTO users(name,email,password_hash,role) VALUES ($1,$2,'x','OPERATOR') RETURNING id", [name, `conferente-${Date.now()}-${Math.random()}@teste.local`])).rows[0];
    return { id: user.id, name };
  };
  /** Segunda nota do mesmo fornecedor (por exemplo, a de transporte): outra chave de acesso e outro número, com duplicata própria. */
  const secondXml = fullXml.replaceAll(accessKey, "35261012345678000123550010000001241000001240").replace("<nNF>123</nNF>", "<nNF>124</nNF>").replace("<nFat>123</nFat>", "<nFat>124</nFat>");

  it("persiste NSU, XML, evento, nota normalizada e itens atomicamente", async () => {
    const distribute = vi.fn().mockResolvedValue({ statusCode: "138", statusMessage: "Documentos localizados", lastNsu: "000000000000003", maxNsu: "000000000000003", documents: [{ nsu: "000000000000001", schema: "resEvento_v1.01.xsd", xml: eventSummaryXml }, { nsu: "000000000000002", schema: "resNFe_v1.01.xsd", xml: summaryXml }, { nsu: "000000000000003", schema: "procNFe_v4.00.xsd", xml: fullXml }] });
    const result = await syncSefazDfe(undefined, { config, distribute });
    expect(result).toMatchObject({ status: "completed", documents: 3, lastNsu: "000000000000003" });
    expect((await pool.query("SELECT last_nsu,max_nsu FROM sefaz_sync_states")).rows[0]).toEqual({ last_nsu: "000000000000003", max_nsu: "000000000000003" });
    expect((await pool.query("SELECT has_full_xml,total_cents,number,status FROM fiscal_invoices")).rows[0]).toMatchObject({ has_full_xml: true, total_cents: "123456", number: "123", status: "CANCELED" });
    expect((await pool.query("SELECT description FROM fiscal_invoice_items")).rows[0].description).toBe("Display de boosters Magic");
    expect((await pool.query("SELECT event_type,invoice_id FROM fiscal_invoice_events")).rows[0]).toMatchObject({ event_type: "110111", invoice_id: expect.any(String) });
    expect((await pool.query("SELECT count(*)::int total FROM products")).rows[0].total).toBe(0);
    const deferred = await syncSefazDfe(undefined, { config, distribute });
    expect(deferred.status).toBe("deferred");
    expect(distribute).toHaveBeenCalledTimes(1);
  });

  it("aguarda confirmação para lançar uma NF-e da SEFAZ no estoque", async () => {
    const distribute = vi.fn().mockResolvedValue({ statusCode: "138", statusMessage: "Documento localizado", lastNsu: "000000000000001", maxNsu: "000000000000001", documents: [{ nsu: "000000000000001", schema: "procNFe_v4.00.xsd", xml: fullXml }] });
    await syncSefazDfe(undefined, { config, distribute });
    expect((await pool.query("SELECT count(*)::int total FROM products")).rows[0].total).toBe(0);
    expect((await pool.query("SELECT count(*)::int total FROM stock_movements")).rows[0].total).toBe(0);
    expect(await receiveFiscalInvoiceStock(await invoiceId())).toEqual({ entered: 1, alreadyEntered: 0, errors: 0 });
    expect((await pool.query("SELECT stock_quantity,cost_cents,active FROM products")).rows[0]).toMatchObject({ stock_quantity: 2, cost_cents: 61728, active: false });
    expect((await pool.query("SELECT type,quantity_delta FROM stock_movements")).rows).toEqual([{ type: "FISCAL_ENTRY", quantity_delta: 2 }]);
    expect(await receiveFiscalInvoiceStock(await invoiceId())).toEqual({ entered: 0, alreadyEntered: 1, errors: 0 });
    expect((await pool.query("SELECT stock_quantity FROM products")).rows[0].stock_quantity).toBe(2);
  });

  it("recupera por chave o XML completo sem lançar estoque automaticamente", async () => {
    const distribute = vi.fn().mockResolvedValue({ statusCode: "138", statusMessage: "Documento localizado", lastNsu: "000000000000001", maxNsu: "000000000000001", documents: [{ nsu: "000000000000001", schema: "resNFe_v1.01.xsd", xml: summaryXml }] });
    const queryByAccessKey = vi.fn().mockResolvedValue({ statusCode: "138", statusMessage: "Documento localizado", lastNsu: "000000000000001", maxNsu: "000000000000001", documents: [{ nsu: "000000000000001", schema: "procNFe_v4.00.xsd", xml: fullXml }] });
    const result = await syncSefazDfe(undefined, { config, distribute, queryByAccessKey });
    expect(queryByAccessKey).toHaveBeenCalledWith(config, expect.any(String));
    expect(result).toMatchObject({ status: "completed", recovered: 1, documents: 2 });
    expect((await pool.query("SELECT has_full_xml FROM fiscal_invoices")).rows[0].has_full_xml).toBe(true);
    expect((await pool.query("SELECT count(*)::int total FROM fiscal_invoice_items")).rows[0].total).toBe(1);
    expect((await pool.query("SELECT count(*)::int total FROM products")).rows[0].total).toBe(0);
  });

  it("adota o último NSU informado pela rejeição 656 e bloqueia nova tentativa", async () => {
    const distribute = vi.fn().mockResolvedValue({ statusCode: "656", statusMessage: "Consumo Indevido", lastNsu: "000000000000736", maxNsu: "000000000000736", documents: [] });
    await expect(syncSefazDfe(undefined, { config, distribute })).rejects.toThrow("SEFAZ 656");
    const state = (await pool.query("SELECT last_nsu,max_nsu,next_sync_at FROM sefaz_sync_states")).rows[0];
    expect(state).toMatchObject({ last_nsu: "000000000000736", max_nsu: "000000000000736" });
    expect(new Date(state.next_sync_at).getTime()).toBeGreaterThan(Date.now() + 60 * 60 * 1000);
  });

  it("importa XML, deixa as duplicatas aguardando a confirmação e só cria produto e estoque depois", async () => {
    const result = await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }, { name: "copia.xml", xml: fullXml }], undefined, config);
    expect(result).toMatchObject({ fileCount: 2, importedCount: 1, duplicateCount: 1, failedCount: 0 });
    expect((await pool.query("SELECT nsu,original_file_name,content_hash,import_batch_id FROM fiscal_dfe_documents")).rows[0]).toMatchObject({ nsu: null, original_file_name: "nota-123.xml", content_hash: expect.stringMatching(/^[a-f0-9]{64}$/), import_batch_id: result.batchId });
    // as duplicatas NÃO entram sozinhas no contas a pagar
    expect((await pool.query("SELECT count(*)::int total FROM financial_accounts WHERE fiscal_invoice_id IS NOT NULL")).rows[0].total).toBe(0);
    expect((await pool.query("SELECT payable_status FROM fiscal_invoices")).rows[0].payable_status).toBe("PENDING");
    expect((await pool.query("SELECT count(*)::int total FROM products")).rows[0].total).toBe(0);

    const user = await actor();
    expect(await confirmFiscalLaunch(await invoiceId(), user)).toMatchObject({ installments: 2, totalCents: 123456, accountId: expect.any(String) });
    const accounts = await pool.query("SELECT id,type,description,counterparty_name,total_cents,status,fiscal_invoice_id,created_by_id FROM financial_accounts WHERE fiscal_invoice_id IS NOT NULL");
    expect(accounts.rows).toHaveLength(1);
    expect(accounts.rows[0]).toMatchObject({ type: "PAYABLE", description: "NF-e 123 · Série 1", counterparty_name: "Distribuidora Coliseu", total_cents: 123456, status: "OPEN", fiscal_invoice_id: expect.any(String), created_by_id: user.id });
    expect((await pool.query("SELECT installment_number,source_reference,due_date::text,amount_cents,status FROM financial_installments WHERE account_id=$1 ORDER BY installment_number", [accounts.rows[0].id])).rows).toEqual([
      { installment_number: 1, source_reference: "001", due_date: "2026-11-13", amount_cents: 61728, status: "OPEN" },
      { installment_number: 2, source_reference: "002", due_date: "2026-12-13", amount_cents: 61728, status: "OPEN" },
    ]);
    expect((await pool.query("SELECT payable_status,payable_decided_by_id FROM fiscal_invoices")).rows[0]).toEqual({ payable_status: "LAUNCHED", payable_decided_by_id: user.id });
    expect((await pool.query("SELECT count(*)::int total FROM audit_logs WHERE action='FISCAL_LAUNCH_CONFIRM'")).rows[0].total).toBe(1);

    await receiveFiscalInvoiceStock(accounts.rows[0].fiscal_invoice_id);
    const product = (await pool.query("SELECT id,name,cost_cents,sale_price_cents,stock_quantity,active,can_split_into_boosters FROM products")).rows[0];
    expect(product).toMatchObject({ name: "Display de boosters Magic", cost_cents: 61728, sale_price_cents: 61728, stock_quantity: 2, active: false, can_split_into_boosters: true });
    expect((await pool.query("SELECT product_id,stock_unit_cost_cents,stock_imported_at,stock_import_error FROM fiscal_invoice_items")).rows[0]).toMatchObject({ product_id: product.id, stock_unit_cost_cents: 61728, stock_imported_at: expect.any(Date), stock_import_error: null });

    // reprocessar o mesmo XML não duplica a conta nem o estoque
    const again = await importFiscalXmlBatch([{ name: "reprocessada.xml", xml: fullXml }], undefined, config);
    expect(again).toMatchObject({ importedCount: 0, duplicateCount: 1, failedCount: 0 });
    expect((await pool.query("SELECT count(*)::int total FROM financial_accounts WHERE fiscal_invoice_id IS NOT NULL")).rows[0].total).toBe(1);
    expect((await pool.query("SELECT payable_status FROM fiscal_invoices")).rows[0].payable_status).toBe("LAUNCHED");
    expect((await pool.query("SELECT stock_quantity FROM products WHERE id=$1", [product.id])).rows[0].stock_quantity).toBe(2);
    expect((await pool.query("SELECT count(*)::int total FROM stock_movements WHERE type='FISCAL_ENTRY'")).rows[0].total).toBe(1);
  });

  it("vincula por EAN e atualiza estoque e custo médio ao confirmar", async () => {
    const category = (await pool.query("INSERT INTO categories(name) VALUES ('TCG') RETURNING id")).rows[0];
    const unit = (await pool.query("INSERT INTO units(code,name) VALUES ('UN','Unidade') RETURNING id")).rows[0];
    const product = (await pool.query("INSERT INTO products(sku,barcode,name,category_id,unit_id,cost_cents,sale_price_cents,stock_quantity,minimum_stock,active) VALUES ('EXISTENTE','7891234567890','Produto existente',$1,$2,500,1000,10,1,true) RETURNING id", [category.id, unit.id])).rows[0];
    const xml = fullXml.replace("SEM GTIN", "7891234567890");
    await importFiscalXmlBatch([{ name: "ean.xml", xml }], undefined, config);
    expect((await pool.query("SELECT stock_quantity FROM products WHERE id=$1", [product.id])).rows[0].stock_quantity).toBe(10);
    await receiveFiscalInvoiceStock(await invoiceId());
    expect((await pool.query("SELECT count(*)::int total FROM products")).rows[0].total).toBe(1);
    expect((await pool.query("SELECT stock_quantity,cost_cents,sale_price_cents,active FROM products WHERE id=$1", [product.id])).rows[0]).toMatchObject({ stock_quantity: 12, cost_cents: 10705, sale_price_cents: 1000, active: true });
    expect((await pool.query("SELECT product_id FROM supplier_product_mappings WHERE supplier_product_code='MTG-BOX'")).rows[0].product_id).toBe(product.id);
  });

  it("sinaliza quantidade fracionária somente ao tentar dar entrada", async () => {
    const xml = fullXml.replace("2.0000", "2.5000");
    await importFiscalXmlBatch([{ name: "fracionada.xml", xml }], undefined, config);
    expect((await pool.query("SELECT stock_import_error FROM fiscal_invoice_items")).rows[0].stock_import_error).toBeNull();
    expect(await receiveFiscalInvoiceStock(await invoiceId())).toEqual({ entered: 0, alreadyEntered: 0, errors: 1 });
    expect((await pool.query("SELECT count(*)::int total FROM products")).rows[0].total).toBe(0);
    expect((await pool.query("SELECT stock_import_error FROM fiscal_invoice_items")).rows[0].stock_import_error).toContain("não é inteira e positiva");
  });

  it("cancela duplicatas e estorna uma entrada já confirmada", async () => {
    await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }], undefined, config);
    await confirmFiscalLaunch(await invoiceId(), await actor());
    await receiveFiscalInvoiceStock(await invoiceId());
    const distribute = vi.fn().mockResolvedValue({ statusCode: "138", statusMessage: "Documento localizado", lastNsu: "000000000000001", maxNsu: "000000000000001", documents: [{ nsu: "000000000000001", schema: "resEvento_v1.01.xsd", xml: eventSummaryXml }] });
    await syncSefazDfe(undefined, { config, distribute });
    expect((await pool.query("SELECT status FROM fiscal_invoices")).rows[0].status).toBe("CANCELED");
    expect((await pool.query("SELECT status FROM financial_accounts WHERE fiscal_invoice_id IS NOT NULL")).rows[0].status).toBe("CANCELED");
    expect((await pool.query("SELECT stock_quantity FROM products")).rows[0].stock_quantity).toBe(0);
    expect((await pool.query("SELECT type,quantity_delta FROM stock_movements ORDER BY created_at")).rows).toEqual([{ type: "FISCAL_ENTRY", quantity_delta: 2 }, { type: "FISCAL_CANCELLATION", quantity_delta: -2 }]);
    expect((await pool.query("SELECT stock_reversed_at,stock_import_error FROM fiscal_invoice_items")).rows[0]).toMatchObject({ stock_reversed_at: expect.any(Date), stock_import_error: null });
  });

  it("rejeita no lote uma NF-e de outro CNPJ sem impedir os demais arquivos", async () => {
    const other = fullXml.replace("98765432000199", "11111111000191");
    const result = await importFiscalXmlBatch([{ name: "valida.xml", xml: fullXml }, { name: "outro-cnpj.xml", xml: other }], undefined, config);
    expect(result).toMatchObject({ importedCount: 1, failedCount: 1 });
    expect(result.results[1]).toMatchObject({ status: "FAILED", message: "A NF-e não pertence ao CNPJ configurado no sistema." });
  });
  describe("confirmação do lançamento no contas a pagar", () => {
    const status = async (number: string) => (await pool.query<{ payable_status: string }>("SELECT payable_status FROM fiscal_invoices WHERE number=$1", [number])).rows[0].payable_status;
    const idOf = async (number: string) => (await pool.query<{ id: string }>("SELECT id FROM fiscal_invoices WHERE number=$1", [number])).rows[0].id;
    const accountCount = async () => (await pool.query<{ total: number }>("SELECT count(*)::int total FROM financial_accounts WHERE fiscal_invoice_id IS NOT NULL")).rows[0].total;

    it("duas notas do mesmo fornecedor (venda e transporte): só entra no a pagar a que for confirmada", async () => {
      await importFiscalXmlBatch([{ name: "venda.xml", xml: fullXml }, { name: "transporte.xml", xml: secondXml }], undefined, config);
      expect(await status("123")).toBe("PENDING");
      expect(await status("124")).toBe("PENDING");
      expect(await accountCount()).toBe(0);
      const user = await actor();

      // nota de transporte: o valor já está na nota de venda, então não vai para o a pagar. O motivo é obrigatório.
      await expect(dismissFiscalLaunch(await idOf("124"), "  ", user)).rejects.toMatchObject({ code: "FISCAL_LAUNCH_REASON" });
      await dismissFiscalLaunch(await idOf("124"), "Nota de transporte: o valor já está na nota de venda", user);
      expect((await pool.query("SELECT payable_status,payable_decision_note,payable_decided_by_id FROM fiscal_invoices WHERE number='124'")).rows[0]).toEqual({ payable_status: "DISMISSED", payable_decision_note: "Nota de transporte: o valor já está na nota de venda", payable_decided_by_id: user.id });
      expect(await accountCount()).toBe(0);
      await expect(dismissFiscalLaunch(await idOf("124"), "De novo, sem estar pendente", user)).rejects.toMatchObject({ code: "FISCAL_LAUNCH_NOT_PENDING" });

      await confirmFiscalLaunch(await idOf("123"), user);
      expect(await accountCount()).toBe(1);
      expect((await pool.query("SELECT total_cents FROM financial_accounts WHERE fiscal_invoice_id IS NOT NULL")).rows[0].total_cents).toBe(123456);
      await expect(dismissFiscalLaunch(await idOf("123"), "Já lançada, não dá para dispensar", user)).rejects.toMatchObject({ code: "FISCAL_LAUNCH_DONE" });
      await expect(confirmFiscalLaunch(await idOf("123"), user)).rejects.toMatchObject({ code: "FISCAL_LAUNCH_DONE" });
      expect(await accountCount()).toBe(1);

      // mudou de ideia: a nota dispensada ainda pode ser lançada
      await confirmFiscalLaunch(await idOf("124"), user);
      expect(await status("124")).toBe("LAUNCHED");
      expect(await accountCount()).toBe(2);
      expect((await pool.query("SELECT action FROM audit_logs WHERE action LIKE 'FISCAL_LAUNCH%' ORDER BY created_at")).rows.map((row) => row.action)).toEqual(["FISCAL_LAUNCH_DISMISS", "FISCAL_LAUNCH_CONFIRM", "FISCAL_LAUNCH_CONFIRM"]);
    });

    it("mostra as duplicatas do XML antes de confirmar", async () => {
      await importFiscalXmlBatch([{ name: "venda.xml", xml: fullXml }], undefined, config);
      const preview = await previewFiscalDuplicates(await idOf("123"));
      expect(preview.billingNumber).toBe("123");
      expect(preview.duplicates).toEqual([{ number: "001", dueDate: "2026-11-13", amountCents: 61728 }, { number: "002", dueDate: "2026-12-13", amountCents: 61728 }]);
    });

    it("nota sem duplicatas não tem o que lançar", async () => {
      const semDuplicatas = fullXml.replace(/<dup>.*<\/dup>/, "");
      await importFiscalXmlBatch([{ name: "sem-dup.xml", xml: semDuplicatas }], undefined, config);
      expect(await status("123")).toBe("NONE");
      await expect(confirmFiscalLaunch(await idOf("123"), await actor())).rejects.toMatchObject({ code: "FISCAL_LAUNCH_NO_DUPLICATES" });
      expect(await accountCount()).toBe(0);
    });

    it("a nota cancelada deixa de esperar o lançamento", async () => {
      await importFiscalXmlBatch([{ name: "venda.xml", xml: fullXml }], undefined, config);
      expect(await status("123")).toBe("PENDING");
      const distribute = vi.fn().mockResolvedValue({ statusCode: "138", statusMessage: "Documento localizado", lastNsu: "000000000000001", maxNsu: "000000000000001", documents: [{ nsu: "000000000000001", schema: "resEvento_v1.01.xsd", xml: eventSummaryXml }] });
      await syncSefazDfe(undefined, { config, distribute });
      expect(await status("123")).toBe("NONE");
      await expect(confirmFiscalLaunch(await idOf("123"), await actor())).rejects.toMatchObject({ code: "FISCAL_LAUNCH_STATUS" });
      expect(await accountCount()).toBe(0);
    });

    it("sincronizar de novo não tira uma nota já lançada nem a dispensada do estado em que ficou", async () => {
      await importFiscalXmlBatch([{ name: "venda.xml", xml: fullXml }, { name: "transporte.xml", xml: secondXml }], undefined, config);
      const user = await actor();
      await confirmFiscalLaunch(await idOf("123"), user);
      await dismissFiscalLaunch(await idOf("124"), "Nota de transporte sem valor a pagar", user);
      await importFiscalXmlBatch([{ name: "venda-2.xml", xml: fullXml }, { name: "transporte-2.xml", xml: secondXml }], undefined, config);
      expect(await status("123")).toBe("LAUNCHED");
      expect(await status("124")).toBe("DISMISSED");
      expect(await accountCount()).toBe(1);
    });
  });

  describe("conferência de recebimento", () => {
    const itemId = async () => (await pool.query<{ id: string }>("SELECT id FROM fiscal_invoice_items LIMIT 1")).rows[0].id;

    it("lança só a quantidade que chegou mantendo o custo unitário da nota", async () => {
      await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }], undefined, config);
      const result = await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED", quantity: 1 }], await actor());
      expect(result).toEqual({ entered: 1, alreadyEntered: 0, errors: 0, missing: 0, skipped: 0, split: 0, splitErrors: [] });
      expect((await pool.query("SELECT stock_quantity,cost_cents FROM products")).rows[0]).toMatchObject({ stock_quantity: 1, cost_cents: 61728 });
      expect((await pool.query("SELECT quantity_delta,notes FROM stock_movements")).rows[0]).toMatchObject({ quantity_delta: 1, notes: expect.stringContaining("recebidas 1 de 2") });
      const again = await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED", quantity: 2 }], await actor());
      expect(again).toMatchObject({ entered: 0, alreadyEntered: 1 });
      expect((await pool.query("SELECT stock_quantity FROM products")).rows[0].stock_quantity).toBe(1);
    });

    it("registra falta e dispensa sem mexer no estoque e permite lançar depois", async () => {
      await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }], undefined, config);
      const user = await actor();
      expect(await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "MISSING" }], user, "Fornecedor envia depois")).toMatchObject({ missing: 1, entered: 0 });
      expect((await pool.query("SELECT stock_import_error FROM fiscal_invoice_items")).rows[0].stock_import_error).toMatch(/^Falta registrada.*Fornecedor envia depois/);
      expect((await pool.query("SELECT count(*)::int total FROM stock_movements")).rows[0].total).toBe(0);
      expect((await pool.query("SELECT count(*)::int total FROM audit_logs WHERE action='FISCAL_STOCK_ITEM_MISSING'")).rows[0].total).toBe(1);

      expect(await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "SKIPPED" }], user)).toMatchObject({ skipped: 1, entered: 0 });
      expect(await receiveFiscalInvoiceStock(await invoiceId())).toEqual({ entered: 0, alreadyEntered: 0, errors: 0 });
      expect((await pool.query("SELECT count(*)::int total FROM stock_movements")).rows[0].total).toBe(0);

      expect(await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED" }], user)).toMatchObject({ entered: 1 });
      expect((await pool.query("SELECT stock_quantity FROM products")).rows[0].stock_quantity).toBe(2);
      expect((await pool.query("SELECT stock_import_error FROM fiscal_invoice_items")).rows[0].stock_import_error).toBeNull();
    });

    it("na entrada, ativa o produto novo e define o preço de venda, com auditoria", async () => {
      await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }], undefined, config);
      const user = await actor();
      expect(await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED", active: true, salePriceCents: 99_900 }], user)).toMatchObject({ entered: 1, errors: 0 });
      expect((await pool.query("SELECT active,sale_price_cents,cost_cents,stock_quantity FROM products")).rows[0]).toEqual({ active: true, sale_price_cents: 99_900, cost_cents: 61_728, stock_quantity: 2 });
      const audit = (await pool.query("SELECT user_id,before,after FROM audit_logs WHERE action='FISCAL_PRODUCT_SETUP'")).rows;
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ user_id: user.id, before: { salePriceCents: 61_728, active: false }, after: { salePriceCents: 99_900, active: true } });
    });

    it("sem escolher nada, o produto novo continua inativo e o preço de venda é o custo", async () => {
      await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }], undefined, config);
      await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED" }], await actor());
      expect((await pool.query("SELECT active,sale_price_cents FROM products")).rows[0]).toEqual({ active: false, sale_price_cents: 61_728 });
      expect((await pool.query("SELECT count(*)::int total FROM audit_logs WHERE action='FISCAL_PRODUCT_SETUP'")).rows[0].total).toBe(0);
    });

    it("produto que já existe mantém a situação quando só o preço é informado e mostra a prévia na conferência", async () => {
      const category = (await pool.query("INSERT INTO categories(name) VALUES ('TCG') RETURNING id")).rows[0];
      const unit = (await pool.query("INSERT INTO units(code,name) VALUES ('UN','Unidade') RETURNING id")).rows[0];
      const product = (await pool.query("INSERT INTO products(sku,barcode,name,category_id,unit_id,cost_cents,sale_price_cents,stock_quantity,minimum_stock,active) VALUES ('EXISTENTE','7891234567890','Produto existente',$1,$2,500,1000,10,1,false) RETURNING id", [category.id, unit.id])).rows[0];
      await importFiscalXmlBatch([{ name: "ean.xml", xml: fullXml.replace("SEM GTIN", "7891234567890") }], undefined, config);
      const preview = await previewFiscalItemProducts(await invoiceId());
      expect([...preview.values()]).toEqual([{ productId: product.id, name: "Produto existente", sku: "EXISTENTE", active: false, salePriceCents: 1000, costCents: 500, canSplit: false }]);
      await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED", salePriceCents: 1500 }], await actor());
      expect((await pool.query("SELECT active,sale_price_cents,stock_quantity FROM products WHERE id=$1", [product.id])).rows[0]).toEqual({ active: false, sale_price_cents: 1500, stock_quantity: 12 });
    });

    it("produto novo não pode ser ativado sem dizer o preço de venda (senão sairia vendendo pelo custo)", async () => {
      await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }], undefined, config);
      await expect(receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED", active: true }], await actor())).rejects.toThrow(/o produto é novo/);
      expect((await pool.query("SELECT count(*)::int total FROM products")).rows[0].total).toBe(0);
      expect((await pool.query("SELECT count(*)::int total FROM stock_movements")).rows[0].total).toBe(0);
      // dizendo o preço, passa
      await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED", active: true, salePriceCents: 90_000 }], await actor());
      expect((await pool.query("SELECT active,sale_price_cents FROM products")).rows[0]).toEqual({ active: true, sale_price_cents: 90_000 });
    });

    it("recusa ativar sem preço de venda e desfaz a conferência inteira", async () => {
      await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }], undefined, config);
      await expect(receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED", active: true, salePriceCents: 0 }], await actor())).rejects.toThrow(/preço de venda/);
      expect((await pool.query("SELECT count(*)::int total FROM stock_movements")).rows[0].total).toBe(0);
      expect((await pool.query("SELECT count(*)::int total FROM products")).rows[0].total).toBe(0);
    });

    it("abre em boosters o que chegou, na própria entrada, e um erro na abertura não desfaz a entrada", async () => {
      await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }], undefined, config);
      const user = await actor();
      const result = await receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED", quantity: 1, split: { boostersPerSource: 36, outputName: "Booster Magic avulso", outputSalePriceCents: 2500 } }], user);
      expect(result).toMatchObject({ entered: 1, split: 1, splitErrors: [] });
      expect((await pool.query("SELECT name,stock_quantity,sale_price_cents,is_loose_booster,active FROM products ORDER BY is_loose_booster")).rows).toEqual([
        { name: "Display de boosters Magic", stock_quantity: 0, sale_price_cents: 61728, is_loose_booster: false, active: false },
        { name: "Booster Magic avulso", stock_quantity: 36, sale_price_cents: 2500, is_loose_booster: true, active: true },
      ]);
      expect((await pool.query("SELECT count(*)::int total FROM audit_logs WHERE action='PRODUCT_SPLIT'")).rows[0].total).toBe(1);
      // segunda nota: abertura inválida (1 booster por unidade) é avisada, mas a entrada fica
      const other = fullXml.replaceAll(accessKey, "35261012345678000123550010000001241000001240").replace("<nNF>123</nNF>", "<nNF>124</nNF>");
      await importFiscalXmlBatch([{ name: "outra.xml", xml: other }], undefined, config);
      const second = (await pool.query<{ id: string }>("SELECT id FROM fiscal_invoices WHERE number='124'")).rows[0].id;
      const item = (await pool.query<{ id: string }>("SELECT id FROM fiscal_invoice_items WHERE invoice_id=$1", [second])).rows[0].id;
      const failed = await receiveFiscalInvoiceItems(second, [{ itemId: item, action: "RECEIVED", split: { boostersPerSource: 1, outputName: "Booster Magic avulso", outputSalePriceCents: 2500 } }], user);
      expect(failed.entered).toBe(1);
      expect(failed.split).toBe(0);
      expect(failed.splitErrors[0]).toMatch(/pelo menos 2 boosters/);
      expect((await pool.query("SELECT stock_quantity FROM products WHERE is_loose_booster=false")).rows[0].stock_quantity).toBe(2);
    });

    it("recusa quantidade acima da nota e itens de outra nota sem alterar o estoque", async () => {
      await importFiscalXmlBatch([{ name: "nota-123.xml", xml: fullXml }], undefined, config);
      const user = await actor();
      await expect(receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: await itemId(), action: "RECEIVED", quantity: 3 }], user)).rejects.toThrow(/não pode ser maior/);
      await expect(receiveFiscalInvoiceItems(await invoiceId(), [{ itemId: "00000000-0000-4000-8000-000000000000", action: "RECEIVED" }], user)).rejects.toThrow(/não pertencem/);
      expect((await pool.query("SELECT count(*)::int total FROM stock_movements")).rows[0].total).toBe(0);
      expect((await pool.query("SELECT count(*)::int total FROM products")).rows[0].total).toBe(0);
    });
  });
});
