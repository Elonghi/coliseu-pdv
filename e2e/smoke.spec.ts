import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import pg from "pg";
import { encryptTotpSecret, generateTotpCode, generateTotpSecret } from "../src/modules/auth/totp";
import { signComandaToken } from "../src/modules/comandas/token";
import { buildNfe } from "../src/modules/platform/demo-data";
import { expect, test, type Page } from "@playwright/test";

const adminEmail = process.env.SEED_ADMIN_EMAIL ?? "admin@coliseu.local";
const operatorEmail = process.env.SEED_OPERATOR_EMAIL ?? "operador@coliseu.local";
const seedPassword = process.env.SEED_ADMIN_PASSWORD ?? "TroqueEstaSenha123!";
const operatorPassword = process.env.SEED_OPERATOR_PASSWORD ?? "TroqueEstaSenha123!";
const playerName = `Jogador E2E ${Date.now()}`;

async function signIn(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail corporativo").fill(email);
  await page.getByLabel("Senha", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Entrar no sistema" }).click();
  await page.waitForURL((url) => url.pathname !== "/login");
}

/* Troca a loja pelo seletor do menu. Numa página pesada o clique pode chegar antes de a hidratação terminar e o evento se perde:
 * repete até o rodapé mostrar a loja escolhida. */
async function chooseStore(page: Page, label: string) {
  const select = page.getByLabel("Loja ativa");
  await expect(async () => {
    await select.selectOption({ label });
    await expect(page.locator(".admin-footer")).toContainText(label, { timeout: 3000 });
  }).toPass({ timeout: 25_000 });
}

/* Entra e segue para o painel. Quem ainda não configurou a loja vê as boas-vindas do acesso guiado na primeira visita: elas cobrem a
 * tela, então são dispensadas aqui para o teste seguir (o fluxo do guia tem teste próprio). */
async function login(page: Page, email: string, password: string) {
  await signIn(page, email, password);
  if (new URL(page.url()).pathname !== "/admin") return;
  await page.getByRole("heading", { name: "Dashboard" }).waitFor();
  // o guia confere o andamento antes de decidir se dá as boas-vindas ("checking"); sem guia montado, o atributo nem existe
  await page.locator("html[data-guide]:not([data-guide=checking])").waitFor({ state: "attached", timeout: 4000 }).catch(() => undefined);
  const later = page.getByRole("button", { name: "Agora não" });
  if (await later.isVisible()) {
    await expect(async () => { if (await later.isVisible()) await later.click(); await expect(later).toBeHidden({ timeout: 2000 }); }).toPass();
    // "Agora não" grava um cookie por uma ação do servidor: navegar antes disso faria as boas-vindas voltarem na página seguinte
    await expect.poll(async () => (await page.context().cookies()).some((cookie) => cookie.name.startsWith("coliseu_guide_"))).toBe(true);
  }
}

test.describe.serial("fluxos essenciais", () => {
  test("landing publica a prévia social do WhatsApp", async ({ page, request }) => {
    await page.goto("/");
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", /Coliseon PDV/);
    await expect(page.locator('meta[property="og:description"]')).toHaveAttribute("content", /PDV, estoque, financeiro/);
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", /opengraph-image/);
    const imageUrl = await page.locator('meta[property="og:image"]').getAttribute("content");
    const parsedImageUrl = new URL(imageUrl!);
    const imageResponse = await request.get(`${parsedImageUrl.pathname}${parsedImageUrl.search}`);
    expect(imageResponse.ok()).toBeTruthy();
    expect(imageResponse.headers()["content-type"]).toContain("image/png");
  });

  test("publica manifest, ícones e página offline do PWA", async ({ page, request }) => {
    await page.goto("/login");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#172744");
    await expect(page.locator('link[rel="icon"]').first()).toHaveAttribute("href", /favicon|icon/);
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveCount(1);
    const manifest = await (await request.get("/manifest.webmanifest")).json();
    expect(manifest).toMatchObject({ name: "Coliseon PDV & Gestão", display: "standalone", start_url: "/login", lang: "pt-BR" });
    expect(manifest.icons.map((icon: { sizes: string; purpose: string }) => `${icon.sizes}:${icon.purpose}`)).toEqual(expect.arrayContaining(["192x192:any", "512x512:any", "512x512:maskable"]));
    for (const icon of manifest.icons as { src: string }[]) expect((await request.get(icon.src)).ok()).toBeTruthy();
    const worker = await request.get("/sw.js");
    expect(worker.ok()).toBeTruthy();
    expect(worker.headers()["cache-control"]).toContain("no-store");
    expect((await request.get("/offline.html")).ok()).toBeTruthy();
  });

  test("login oferece sessão persistente sem armazenar a senha", async ({ page, context }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { name: "Bem-vindo de volta" })).toBeVisible();
    await page.getByLabel("E-mail corporativo").fill(adminEmail);
    await page.getByLabel("Senha", { exact: true }).fill(seedPassword);
    await page.getByLabel("Manter conectado neste dispositivo").check();
    await page.getByRole("button", { name: "Entrar no sistema" }).click();
    await page.waitForURL((url) => url.pathname !== "/login");
    const session = (await context.cookies()).find((cookie) => cookie.name === "coliseu_session");
    expect(session?.httpOnly).toBeTruthy();
    expect(session?.expires ?? 0).toBeGreaterThan(Date.now() / 1000 + 28 * 86_400);
  });

  test("administrador entra e visualiza o dashboard", async ({ page }) => {
    await login(page, adminEmail, seedPassword);
    await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Novo", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Legado", exact: true })).toHaveCount(0);
    await expect(page.getByText("Faturamento — últimos 14 dias")).toBeVisible();
    await expect(page.getByText("Fluxo financeiro realizado — últimos 14 dias")).toBeVisible();
    const { version } = JSON.parse(readFileSync("package.json", "utf8")) as { version: string };
    await expect(page.locator(".admin-footer")).toContainText(`Versão ${version}`);
    await expect(page.locator(".admin-footer")).toContainText("Coliseu TCG");
    await page.getByRole("button", { name: "Recolher menu" }).click();
    await expect(page.getByRole("button", { name: "Expandir menu" })).toBeVisible();
    await page.getByRole("button", { name: "Expandir menu" }).click();
    await page.getByRole("button", { name: "Operação" }).click();
    await expect(page.getByRole("link", { name: "Vendas" })).toBeHidden();
    await page.getByRole("button", { name: "Operação" }).click();
    await expect(page.getByRole("link", { name: "Vendas" })).toBeVisible();
  });

  test("administrador acessa as novas áreas operacionais", async ({ page }) => {
    await login(page, adminEmail, seedPassword);
    for (const [path, heading] of [
      ["/admin/cash", "Caixas"],
      ["/admin/printers", "Impressoras"],
      ["/admin/whatsapp", "Avisos no WhatsApp"],
      ["/admin/inventory", "Inventários"],
      ["/admin/purchases", "Pedidos de compra"],
      ["/admin/labels", "Etiquetas"],
      ["/admin/audit", "Auditoria"],
      ["/security", "Autenticação em duas etapas"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    }
  });

  test("administrador cadastra jogador para uso de crédito", async ({ page }) => {
    await login(page, adminEmail, seedPassword);
    await page.goto("/admin/players");
    await page.getByRole("button", { name: "Novo jogador" }).click();
    const createForm = page.getByRole("dialog");
    await createForm.getByLabel("Nome").fill(playerName);
    await createForm.getByLabel("E-mail").fill(`jogador-e2e-${Date.now()}@coliseu.local`);
    await createForm.getByRole("button", { name: "Salvar" }).click();
    await expect(page.locator("td b", { hasText: playerName })).toBeVisible();
  });

  test("usuário novo nasce vinculado à loja e o lojista titular não pode ser rebaixado", async ({ page }) => {
    const email = `usuario-e2e-${Date.now()}@coliseu.local`;
    await login(page, adminEmail, seedPassword);
    await page.goto("/admin/users");
    const owner = page.locator("tr", { hasText: adminEmail });
    await expect(owner.getByText("Lojista", { exact: true })).toBeVisible();
    await expect(owner.getByText("Todas as lojas")).toBeVisible();

    await page.getByRole("button", { name: "Novo usuário" }).click();
    const createForm = page.getByRole("dialog");
    await createForm.getByLabel("Nome").fill("Usuário E2E");
    await createForm.getByLabel("E-mail").fill(email);
    await createForm.getByLabel("Senha").fill("SenhaE2E-12345");
    await createForm.getByRole("button", { name: "Criar usuário" }).click();
    await expect(page.locator("tr", { hasText: email }).getByText("Coliseu TCG")).toBeVisible();

    await owner.getByRole("button", { name: "Editar" }).click();
    const editForm = page.getByRole("dialog");
    await editForm.getByLabel("Perfil").selectOption("OPERATOR");
    await editForm.getByRole("button", { name: "Salvar alterações" }).click();
    await expect(page.getByText("O lojista titular da conta não pode ser desativado nem rebaixado.")).toBeVisible();
  });

  test("administrador acessa o painel de notas fiscais", async ({ page }) => {
    await login(page, adminEmail, seedPassword);
    await page.goto("/admin/fiscal");
    await expect(page.getByRole("heading", { name: "Notas fiscais", exact: true })).toBeVisible();
    await expect(page.getByLabel("Empresa emitente")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sincronizar agora" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Importar XMLs" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Documentos" })).toBeVisible();
    await page.getByRole("link", { name: "Entradas e saídas" }).first().click();
    await expect(page.getByRole("heading", { name: "Notas de entrada e saída" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Notas de entrada" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Notas de saída" })).toBeVisible();
    await page.goto("/admin/fiscal");
    await page.getByRole("link", { name: "Importação e SEFAZ" }).first().click();
    await expect(page.getByRole("heading", { name: "Importação e SEFAZ" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sincronizar agora" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Importar XMLs" })).toBeVisible();
  });

  test("financeiro mantém contas automáticas e informa a baixa manual", async ({ page }) => {
    await login(page, adminEmail, seedPassword);
    await page.goto("/admin/finance");
    await expect(page.getByRole("heading", { name: "Contas a pagar e receber" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Duplicatas por fornecedor" })).toBeVisible();
    await expect(page.getByLabel("Fornecedor")).toBeVisible();
    await expect(page.getByRole("group", { name: "Vencimento" })).toBeVisible();
    await page.getByText("Datas e valores").click();
    await expect(page.getByLabel("Saldo mínimo (R$)")).toBeVisible();
    await expect(page.getByText("Contas e liquidações geradas automaticamente pelas operações do sistema.")).toBeVisible();
    await expect(page.getByText("Como a SEFAZ não informa pagamentos, a baixa das duplicatas é registrada manualmente.")).toBeVisible();
  });

  test("administrador encontra somente produtos habilitados para abrir", async ({ page }) => {
    await login(page, adminEmail, seedPassword);
    await page.goto("/admin/stock");
    await page.getByRole("button", { name: "Abrir produto em boosters" }).click();
    await expect(page.getByRole("heading", { name: "Abrir produto em boosters" })).toBeVisible();
    const source = page.getByLabel("Produto para abrir");
    await expect(source.locator("option", { hasText: "Magic Foundations — Play Booster Box" })).toHaveCount(1);
    await expect(source.locator("option", { hasText: "Pokémon TCG — Triple Pack Blister" })).toHaveCount(1);
    await expect(source.locator("option", { hasText: "Pokémon Surging Sparks — Elite Trainer Box" })).toHaveCount(1);
    await expect(source.locator("option", { hasText: "Magic Foundations — Play Booster ·" })).toHaveCount(0);
    await expect(page.getByLabel("Quantidade de boxes/unidades a abrir")).toBeVisible();
    await expect(page.getByLabel("Boosters por box/unidade")).toBeVisible();
    await expect(page.getByLabel("Venda unitária (R$)")).toBeVisible();
    await expect(page.getByLabel("Nome do booster avulso")).toBeVisible();
  });

  test("operador realiza a venda de Coca-Cola com PIX", async ({ page }) => {
    await login(page, operatorEmail, operatorPassword);
    const searchResponse = page.waitForResponse((response) => response.url().includes("/api/pos/products?q="));
    await page.getByPlaceholder("Nome, SKU ou código de barras").fill("Coca-Cola");
    await expect((await searchResponse).ok()).toBeTruthy();
    await page.getByText("Refrigerante Coca-Cola 2L").first().click();
    await page.getByRole("button", { name: /Finalizar venda/ }).click();
    await page.getByLabel("PIX").fill("9,00");
    const saleResponse = page.waitForResponse((response) => response.url().endsWith("/api/sales"));
    await page.getByRole("button", { name: "Confirmar venda" }).click();
    await expect((await saleResponse).status()).toBe(201);
    await expect(page.getByText("Venda concluída")).toBeVisible();
  });

  test("operador combina o PDV com crédito do jogador", async ({ page }) => {
    await login(page, operatorEmail, operatorPassword);
    const productResponse = page.waitForResponse((response) => response.url().includes("/api/pos/products?q="));
    await page.getByPlaceholder("Nome, SKU ou código de barras").fill("Água mineral");
    await expect((await productResponse).ok()).toBeTruthy();
    await page.getByText("Água mineral 500ml").first().click();
    await page.getByRole("button", { name: /Finalizar venda/ }).click();
    await page.getByLabel("PIX").fill("");
    await page.getByLabel("Crédito do jogador").fill("3,00");
    const playerResponse = page.waitForResponse((response) => response.url().includes("/api/pos/players?q="));
    await page.getByPlaceholder("Nome, e-mail ou telefone").fill(playerName);
    await expect((await playerResponse).ok()).toBeTruthy();
    await page.getByRole("button", { name: new RegExp(playerName) }).first().click();
    await expect(page.getByText("Saldo disponível (pode ficar negativo)")).toBeVisible();
    const saleResponse = page.waitForResponse((response) => response.url().endsWith("/api/sales"));
    await page.getByRole("button", { name: "Confirmar venda" }).click();
    await expect((await saleResponse).status()).toBe(201);
    await expect(page.getByText("Venda concluída")).toBeVisible();
  });
  test("lojista com mais de uma loja escolhe a loja ativa e o sistema grava nela", async ({ page }) => {
    test.skip(!process.env.DATABASE_URL, "precisa acessar o banco para criar a segunda loja");
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const account = (await db.query<{ id: string }>("SELECT id FROM accounts LIMIT 1")).rows[0].id;
    const second = (await db.query<{ id: string }>("INSERT INTO stores (account_id,name) VALUES ($1,'Loja E2E') RETURNING id", [account])).rows[0].id;
    const registerName = `Caixa E2E ${Date.now()}`;
    try {
      await login(page, adminEmail, seedPassword);
      await page.goto("/admin");
      await expect(page.locator(".admin-footer")).toContainText("Todas as lojas (2)");
      const switcher = page.getByLabel("Loja ativa");
      await expect(switcher).toBeVisible();
      await expect(page.getByRole("heading", { name: "Por loja" })).toBeVisible();
      await expect(page.getByRole("cell", { name: "Loja E2E" })).toBeVisible();

      // na visão de todas as lojas só se lê: gravar pede para escolher a loja
      await page.goto("/admin/cash");
      await page.getByRole("button", { name: "Novo caixa" }).click();
      await page.getByRole("dialog").getByLabel("Nome").fill(registerName);
      await page.getByRole("dialog").getByRole("button", { name: "Cadastrar caixa" }).click();
      await expect(page.getByText("Escolha uma loja específica")).toBeVisible();
      await page.keyboard.press("Escape");

      // escolhendo a loja, o caixa é gravado nela
      await switcher.selectOption({ label: "Loja E2E" });
      await expect(page.locator(".admin-footer")).toContainText("Loja E2E");
      // o seletor mostra a loja escolhida (antes voltava para a anterior até recarregar a página)
      await expect(switcher).toHaveValue(second);
      await page.getByRole("button", { name: "Novo caixa" }).click();
      await page.getByRole("dialog").getByLabel("Nome").fill(registerName);
      await page.getByRole("dialog").getByRole("button", { name: "Cadastrar caixa" }).click();
      await expect.poll(async () => (await db.query<{ store_id: string }>("SELECT store_id FROM cash_registers WHERE name=$1", [registerName])).rows[0]?.store_id).toBe(second);

      // cada loja tem os seus produtos: a loja nova começa sem nenhum (o banco só devolve os dela), e o aviso diz de qual loja é a lista
      const enforced = Boolean(process.env.APP_DATABASE_URL);
      await page.goto("/admin/products");
      await expect(page.locator(".stock-scope")).toContainText("Produtos e saldo da loja Loja E2E");
      await expect(page.getByRole("link", { name: "Novo produto" }).first()).toBeVisible();
      if (enforced) {
        await expect(page.getByText("Nenhum produto encontrado")).toBeVisible();
        await page.goto("/admin/stock");
        await expect(page.getByText("Nenhum produto encontrado")).toBeVisible();
      }

      // o PDV não funciona na visão de todas as lojas
      await switcher.selectOption({ label: "Todas as lojas" });
      await expect(switcher).toHaveValue("all");
      await expect(page.locator(".admin-footer")).toContainText("Todas as lojas (2)");
      // na visão de todas as lojas cada produto mostra a loja dele, e o que exige uma loja fica desabilitado
      const firstStore = (await db.query<{ name: string }>("SELECT name FROM stores WHERE account_id=$1 AND id<>$2 ORDER BY created_at LIMIT 1", [account, second])).rows[0].name;
      await page.goto("/admin/products");
      await expect(page.locator(".stock-scope")).toContainText("Produtos e saldos das 2 lojas");
      await expect(page.locator(".stock-breakdown").first()).toHaveText(firstStore);
      await expect(page.getByRole("button", { name: "Novo produto" })).toBeDisabled();
      await page.goto("/admin/stock");
      await expect(page.getByRole("button", { name: "Ajustar estoque" })).toBeDisabled();
      await expect(page.getByRole("button", { name: "Abrir produto em boosters" })).toBeDisabled();
      await page.goto("/pdv");
      await expect(page.getByRole("heading", { name: "Escolha a loja do caixa" })).toBeVisible();
    } finally {
      await db.query("DELETE FROM cash_registers WHERE name=$1", [registerName]);
      await db.query("DELETE FROM user_stores WHERE store_id=$1", [second]);
      await db.query("DELETE FROM stores WHERE id=$1", [second]);
      await db.end();
    }
  });
  test("o administrador do sistema cria um lojista novo, que só enxerga o que é dele", async ({ page, browser }) => {
    test.skip(!process.env.DATABASE_URL, "precisa acessar o banco para dar o acesso de administrador do sistema");
    const enforced = Boolean(process.env.APP_DATABASE_URL);
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const stamp = Date.now();
    const ownerEmail = `titular-${stamp}@novolojista.test`;
    const ownerPassword = "SenhaProvisoria-2026";
    await db.query("UPDATE users SET is_platform_admin=true WHERE lower(email)=lower($1)", [adminEmail]);
    try {
      await login(page, adminEmail, seedPassword);
      await page.goto("/plataforma");
      await expect(page.getByRole("heading", { name: "Lojistas", exact: true })).toBeVisible();
      await expect(page.getByText(enforced ? "Isolamento entre lojistas no banco: ativo" : "Isolamento entre lojistas no banco: NÃO está valendo")).toBeVisible();

      await page.getByRole("button", { name: "Novo lojista" }).click();
      const form = page.getByRole("dialog");
      await form.getByLabel("Nome do lojista (cliente)").fill(`Lojista E2E ${stamp}`);
      await form.getByLabel("Nome da loja").fill("Loja Centro E2E");
      await form.getByLabel("Nome", { exact: true }).fill("Titular E2E");
      await form.getByLabel("E-mail", { exact: true }).fill(ownerEmail);
      await form.getByLabel("Senha provisória").fill(ownerPassword);
      await form.getByRole("button", { name: "Criar lojista" }).click();

      if (!enforced) {
        // sem as travas valendo, o segundo lojista é recusado com a orientação
        await expect(page.getByText("ative o isolamento do banco")).toBeVisible();
        return;
      }
      await expect(page.getByText("Lojista criado.")).toBeVisible();
      await page.getByRole("row", { name: new RegExp(`Lojista E2E ${stamp}`) }).getByRole("link", { name: "Abrir" }).click();
      await expect(page.getByRole("heading", { name: `Lojista E2E ${stamp}` })).toBeVisible();
      await page.getByRole("button", { name: "Adicionar loja" }).click();
      await page.getByRole("dialog").getByLabel("Nome da loja").fill("Loja Shopping E2E");
      await page.getByRole("dialog").getByRole("button", { name: "Adicionar loja" }).click();
      await expect(page.getByRole("cell", { name: "Loja Shopping E2E" })).toBeVisible();

      // o titular novo entra, enxerga as duas lojas dele e nada do outro lojista
      const context = await browser.newContext();
      const titular = await context.newPage();
      await login(titular, ownerEmail, ownerPassword);
      await titular.goto("/admin");
      await expect(titular.locator(".admin-footer")).toContainText("Todas as lojas (2)");
      await expect(titular.getByLabel("Loja ativa")).toBeVisible();
      await titular.goto("/admin/products");
      await expect(titular.getByText("Coca-Cola")).toHaveCount(0);
      await titular.goto("/admin/users");
      await expect(titular.getByText(adminEmail)).toHaveCount(0);
      await expect(titular.getByText(ownerEmail)).toBeVisible();
      await titular.goto("/plataforma");
      await expect(titular.getByRole("heading", { name: "Lojistas", exact: true })).toHaveCount(0);
      await context.close();

      // suspenso, o titular não entra mais
      await page.getByRole("button", { name: "Suspender" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Suspender agora" }).click();
      await expect(page.getByText("Lojista suspenso.")).toBeVisible();
      const blocked = await browser.newContext();
      const attempt = await blocked.newPage();
      await attempt.goto("/login");
      await attempt.getByLabel("E-mail corporativo").fill(ownerEmail);
      await attempt.getByLabel("Senha", { exact: true }).fill(ownerPassword);
      await attempt.getByRole("button", { name: "Entrar no sistema" }).click();
      await expect(attempt.getByText("E-mail ou senha inválidos.")).toBeVisible();
      await blocked.close();
    } finally {
      const created = await db.query<{ id: string }>("SELECT id FROM accounts WHERE name=$1", [`Lojista E2E ${stamp}`]);
      for (const { id } of created.rows) {
        await db.query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE account_id=$1)", [id]);
        await db.query("DELETE FROM audit_logs WHERE account_id=$1", [id]);
        await db.query("DELETE FROM users WHERE account_id=$1", [id]);
        await db.query("DELETE FROM stores WHERE account_id=$1", [id]);
        await db.query("DELETE FROM accounts WHERE id=$1", [id]);
      }
      await db.query("UPDATE users SET is_platform_admin=false WHERE lower(email)=lower($1)", [adminEmail]);
      await db.end();
    }
  });
  test("primeiro acesso do lojista novo: o acesso guiado conduz do zero até a primeira venda", async ({ page, browser }) => {
    test.setTimeout(240_000);
    test.skip(!process.env.DATABASE_URL || !process.env.APP_DATABASE_URL, "precisa do banco e do isolamento ativo para criar um lojista novo");
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const stamp = Date.now();
    const ownerEmail = `guia-${stamp}@novolojista.test`;
    const ownerPassword = "SenhaProvisoria-2026";
    const accountName = `Lojista Guia ${stamp}`;
    await db.query("UPDATE users SET is_platform_admin=true WHERE lower(email)=lower($1)", [adminEmail]);
    try {
      await login(page, adminEmail, seedPassword);
      await page.goto("/plataforma");
      await page.getByRole("button", { name: "Novo lojista" }).click();
      const form = page.getByRole("dialog");
      await form.getByLabel("Nome do lojista (cliente)").fill(accountName);
      await form.getByLabel("Nome da loja").fill("Loja do Guia");
      await form.getByLabel("Nome", { exact: true }).fill("Titular do Guia");
      await form.getByLabel("E-mail", { exact: true }).fill(ownerEmail);
      await form.getByLabel("Senha provisória").fill(ownerPassword);
      await form.getByRole("button", { name: "Criar lojista" }).click();
      await expect(page.getByText("Lojista criado.")).toBeVisible();

      const context = await browser.newContext();
      const titular = await context.newPage();
      const title = titular.locator(".guide-bubble h3");
      const target = titular.locator(".guide-target");
      /** O balão diz o que fazer e aponta o elemento real: o teste só faz o que o balão manda. */
      const guide = (text: string) => expect(title).toHaveText(text, { timeout: 15_000 });

      // primeiro acesso: boas-vindas com os seis passos
      await signIn(titular, ownerEmail, ownerPassword);
      await expect(titular.getByRole("heading", { name: "Bem-vindo, Titular!" })).toBeVisible();
      await expect(titular.locator(".guide-welcome li")).toHaveCount(6);
      await expect(async () => { await titular.getByRole("button", { name: "Começar o acesso guiado" }).click(); await expect(titular.locator(".guide-bubble")).toBeVisible({ timeout: 3000 }); }).toPass();

      // 1. categoria
      await guide("Abra Categorias"); await target.click();
      await guide("Dê um nome à categoria"); await target.fill("Cartas avulsas");
      await guide("Salve a categoria"); await target.click();

      // 2 e 3. produto, já com estoque inicial
      await guide("Abra Produtos"); await target.click();
      await guide("Cadastre o produto"); await target.click();
      await guide("SKU do produto"); await target.fill("BOOSTER-01");
      await guide("Nome do produto"); await target.fill("Booster do Guia");
      await guide("Quanto custou"); await target.fill("6,00");
      await guide("Preço de venda"); await target.fill("10,00");
      await guide("Quantas unidades você tem?"); await target.fill("5");
      await guide("Tudo pronto"); await target.click();

      // 4. caixa (o passo do estoque já foi feito junto com o produto)
      await guide("Abra Caixas"); await target.click();
      await guide("Cadastre o caixa"); await target.click();
      await guide("Dê um nome ao caixa"); await target.fill("Caixa balcão");
      await guide("Salve o caixa"); await target.click();

      // 5. abrir o caixa
      await guide("Abra o caixa do dia"); await target.click();
      await guide("Fundo de troco"); await target.focus(); await titular.keyboard.press("Tab");
      await guide("Abra o caixa"); await target.click();

      // 6. primeira venda no PDV
      await guide("Abra o PDV"); await target.click();
      await guide("Busque o produto"); await target.fill("Booster");
      await guide("Adicione ao carrinho"); await target.click();
      await guide("Finalize a venda"); await target.click();
      const sale = titular.waitForResponse((response) => response.url().endsWith("/api/sales"));
      await guide("Confirme a venda"); await target.click();
      expect((await sale).status()).toBe(201);

      // terminou: comemora uma vez e o guia não volta
      await expect(titular.getByRole("heading", { name: "Tudo pronto, Titular!" })).toBeVisible({ timeout: 15_000 });
      await titular.getByRole("button", { name: "Concluir" }).click();
      await titular.goto("/admin");
      await expect(titular.getByRole("heading", { name: "Dashboard" })).toBeVisible();
      await expect(titular.locator(".guide-bubble, .guide-welcome, .guide-card")).toHaveCount(0);
      await titular.goto("/admin/primeiros-passos");
      await expect(titular.getByRole("heading", { name: "Tudo pronto para vender" })).toBeVisible();
      await expect(titular.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "6");
      await context.close();
    } finally {
      await db.query("UPDATE accounts SET active=false WHERE name=$1", [accountName]);
      await db.query("UPDATE users SET is_platform_admin=false WHERE lower(email)=lower($1)", [adminEmail]);
      await db.end();
    }
  });
  test("o cliente de demonstração criado pelo painel traz lojas, etiquetas, notas fiscais e vendas prontas para apresentar", async ({ page, browser }) => {
    test.setTimeout(240_000);
    test.skip(!process.env.DATABASE_URL, "precisa acessar o banco para dar o acesso de administrador do sistema");
    const enforced = Boolean(process.env.APP_DATABASE_URL);
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const stamp = Date.now();
    const email = `demo-${stamp}@coliseon.test`;
    const password = "SenhaDemonstracao-26";
    await db.query("UPDATE users SET is_platform_admin=true WHERE lower(email)=lower($1)", [adminEmail]);
    try {
      await login(page, adminEmail, seedPassword);
      await page.goto("/plataforma");
      await page.getByRole("button", { name: "Cliente de demonstração" }).click();
      const form = page.getByRole("dialog");
      await form.getByLabel("Nome do cliente").fill(`Demo E2E ${stamp}`);
      await form.getByLabel("E-mail do titular").fill(email);
      await form.getByLabel("Senha de todos os acessos").fill(password);
      await form.getByRole("button", { name: "Criar demonstração" }).click();
      if (!enforced) {
        await expect(page.getByText("ative o isolamento do banco")).toBeVisible({ timeout: 60_000 });
        return;
      }
      await expect(page.getByText("Demonstração criada:")).toBeVisible({ timeout: 120_000 });

      const titularContext = await browser.newContext();
      const titular = await titularContext.newPage();
      await login(titular, email, password);
      await titular.goto("/admin");
      await expect(titular.locator(".admin-footer")).toContainText("Todas as lojas (2)");
      // a demonstração já nasce com a loja pronta: o acesso guiado não tem o que guiar e não aparece
      await titular.locator("html[data-guide]:not([data-guide=checking])").waitFor({ state: "attached", timeout: 6000 }).catch(() => undefined);
      await expect(titular.locator(".guide-welcome, .guide-bubble")).toHaveCount(0);
      await expect(titular.getByRole("heading", { name: "Por loja" })).toBeVisible();
      await expect(titular.getByRole("cell", { name: "Loja Centro" })).toBeVisible();
      await expect(titular.getByRole("cell", { name: "Loja Shopping" })).toBeVisible();
      await titular.goto("/admin/labels");
      await expect(titular.locator(".print-label").first()).toBeVisible();
      await titular.goto("/admin/fiscal");
      await expect(titular.locator("td", { hasText: "Distribuidora Cards e Games Ltda" }).first()).toBeVisible();
      // As notas de cada loja têm o CNPJ da própria loja (não o do ambiente): todas são entradas e as pendentes aceitam a conferência.
      await titular.goto("/admin/fiscal/movements");
      const hrefs = await titular.locator("a", { hasText: "Detalhes" }).evaluateAll((links) => links.map((link) => link.getAttribute("href")!));
      expect(hrefs.length).toBeGreaterThanOrEqual(6);
      let pending: string | null = null;
      for (const href of hrefs) {
        await titular.goto(href);
        await expect(titular.getByText("Nota sem entrada de estoque")).toHaveCount(0);
        if (!pending && (await titular.getByRole("button", { name: "Dar entrada no estoque" }).count())) pending = href;
      }
      expect(pending, "nenhuma nota pendente oferece 'Dar entrada no estoque'").not.toBeNull();
      await titular.goto(pending!);
      await titular.getByRole("button", { name: "Dar entrada no estoque" }).click();
      await titular.getByRole("dialog").getByRole("button", { name: "Confirmar conferência" }).click();
      await expect(titular.getByText("Entrada concluída")).toBeVisible({ timeout: 30_000 });
      await titular.goto("/admin/products");
      await expect(titular.getByText("Play Booster Bloomburrow").first()).toBeVisible();
      // cada loja com os seus produtos: a Shopping não trabalha com cartas avulsas
      await chooseStore(titular, "Loja Centro");
      await expect(titular.locator(".stock-scope")).toContainText("Loja Centro");
      await expect(titular.getByText("Carta avulsa — Anel Solar (NM)")).toBeVisible();
      await chooseStore(titular, "Loja Shopping");
      await expect(titular.locator(".stock-scope")).toContainText("Loja Shopping");
      await expect(titular.getByText("Play Booster Bloomburrow").first()).toBeVisible();
      await expect(titular.getByText("Carta avulsa — Anel Solar (NM)")).toHaveCount(0);
      await titularContext.close();

      const managerContext = await browser.newContext();
      const manager = await managerContext.newPage();
      await login(manager, email.replace("@", "+gerente-shopping@"), password);
      await manager.goto("/admin");
      await expect(manager.locator(".admin-footer")).toContainText("Loja Shopping");
      await expect(manager.getByLabel("Loja ativa")).toHaveCount(0);
      await managerContext.close();
    } finally {
      await db.query("UPDATE accounts SET active=false WHERE name=$1", [`Demo E2E ${stamp}`]);
      await db.query("UPDATE users SET is_platform_admin=false WHERE lower(email)=lower($1)", [adminEmail]);
      await db.end();
    }
  });
  test("o código do 2FA só é pedido num segundo passo, depois da senha, e só para quem tem 2FA ativo", async ({ page }) => {
    test.skip(!process.env.DATABASE_URL || !(process.env.TOTP_ENCRYPTION_KEY ?? process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY), "precisa do banco e da chave do 2FA no mesmo ambiente do servidor");
    const secret = generateTotpSecret();
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query("UPDATE users SET totp_enabled=true, totp_secret_encrypted=$2 WHERE lower(email)=lower($1)", [operatorEmail, encryptTotpSecret(secret)]);
    const fillCredentials = async (password: string) => {
      await page.getByLabel("E-mail corporativo").fill(operatorEmail);
      await page.getByLabel("Senha", { exact: true }).fill(password);
      await page.getByRole("button", { name: "Entrar no sistema" }).click();
    };
    try {
      // A primeira tela não mostra o campo do código.
      await page.goto("/login");
      await expect(page.getByLabel(/Código/)).toHaveCount(0);
      await expect(page.getByText("2FA")).toHaveCount(0);

      // Senha errada: erro genérico, sem revelar que a conta tem 2FA.
      await fillCredentials("senha-errada-123");
      await expect(page.locator(".login-form .notice-error")).toContainText("E-mail ou senha inválidos.");
      await expect(page.getByLabel("Código de verificação")).toHaveCount(0);

      // Senha certa: aparece o segundo passo. Um código errado é recusado, e "Voltar" retorna à senha (campo vazio).
      await fillCredentials(operatorPassword);
      await expect(page.getByText("Verificação em duas etapas")).toBeVisible();
      await expect(page).toHaveURL(/\/login/);
      const valid = new Set([-30_000, 0, 30_000].map((shift) => generateTotpCode(secret, Date.now() + shift)));
      const wrong = Array.from({ length: 10 }, (_, index) => String(111111 * index).padStart(6, "0")).find((code) => !valid.has(code))!;
      await page.getByLabel("Código de verificação").fill(wrong);
      await page.getByRole("button", { name: "Entrar no sistema" }).click();
      await expect(page.locator(".login-form .notice-error")).toContainText("Código de autenticação em duas etapas inválido.");
      await page.getByRole("button", { name: "Voltar" }).click();
      await expect(page.getByLabel("Senha", { exact: true })).toHaveValue("");
      await expect(page.getByLabel("Código de verificação")).toHaveCount(0);
      await expect(page.locator(".login-form .notice-error")).toHaveCount(0);

      // Senha de novo e o código certo: entra.
      await fillCredentials(operatorPassword);
      await page.getByLabel("Código de verificação").fill(generateTotpCode(secret));
      await page.getByRole("button", { name: "Entrar no sistema" }).click();
      await page.waitForURL((url) => url.pathname !== "/login");
      await expect(page).toHaveURL(/\/pdv/);
    } finally {
      await db.query("UPDATE users SET totp_enabled=false, totp_secret_encrypted=NULL WHERE lower(email)=lower($1)", [operatorEmail]);
      await db.query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE lower(email)=lower($1))", [operatorEmail]);
      await db.end();
    }
  });
  test("comandas: o cliente escaneia o QR, pede pelo celular dentro da loja, o balcão cobra no PDV e completa o cadastro", async ({ page, browser, baseURL }) => {
    test.setTimeout(240_000);
    test.skip(!process.env.COMANDA_LINK_SECRET, "precisa do mesmo COMANDA_LINK_SECRET do servidor para montar o link do QR");
    const store = { latitude: -23.55052, longitude: -46.633308 };
    const product = "Refrigerante Coca-Cola 2L";
    await login(page, adminEmail, seedPassword);

    // 1. o administrador liga as comandas, define onde a loja fica, cadastra 3 comandas e monta o cardápio do celular
    await page.goto("/admin/comandas/configuracoes");
    await page.getByLabel("Latitude").fill(String(store.latitude));
    await page.getByLabel("Longitude").fill(String(store.longitude));
    await page.getByLabel(/Raio permitido/).fill("150");
    await page.getByLabel(/Receber pedidos pelo celular/).check();
    await page.getByRole("button", { name: "Salvar configurações" }).click();
    await expect(page.getByText("Configurações salvas.")).toBeVisible();

    // cada execução cadastra uma comanda de número novo, para o teste não depender do que sobrou de execuções anteriores
    const number = 1000 + Math.floor(Math.random() * 8000);
    await page.goto("/admin/comandas/cadastro");
    await page.getByLabel("Da comanda número").fill(String(number));
    await page.getByRole("button", { name: "Cadastrar", exact: true }).click();
    await expect(page.getByText("1 comanda(s) cadastrada(s).")).toBeVisible();

    await page.goto("/admin/comandas/cardapio");
    await page.getByRole("checkbox", { name: new RegExp(product) }).check();
    await page.getByRole("button", { name: "Salvar cardápio" }).click();
    await expect(page.getByText(/Cardápio salvo/)).toBeVisible();

    await page.goto("/admin/comandas/qrcodes");
    await expect(page.locator(".qr-card").filter({ hasText: String(number) }).locator(".qr-code svg")).toBeVisible();
    await expect(page.getByRole("button", { name: "Imprimir QR Codes" })).toBeVisible();

    // 2. o balcão abre a comanda para um cliente sem cadastro (cadastro provisório)
    await page.goto("/admin/comandas");
    const card = page.locator(".comanda-card.is-free").filter({ has: page.locator(".comanda-number", { hasText: new RegExp(`^${number}$`) }) });
    await card.getByRole("button", { name: "Abrir" }).click();
    await page.getByRole("tab", { name: "Cadastro provisório" }).click();
    await page.getByLabel("Nome do cliente").fill("Cliente E2E");
    await page.getByRole("button", { name: "Abrir comanda" }).click();
    await expect(page).toHaveURL(/\/admin\/comandas\/[0-9a-f-]{36}$/);
    const comandaId = page.url().split("/").pop()!;
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Comanda ${number}`);
    const link = `${baseURL}/pedidos/${signComandaToken(comandaId, 1)}`;
    await expect(page.getByText("Cadastro provisório").first()).toBeVisible();

    // 3. o cliente (celular) escaneia o QR. Sem permitir a localização, ou longe da loja, o pedido é barrado
    const mobile = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
    const denied = await browser.newContext({ ...mobile, permissions: [] });
    const deniedPage = await denied.newPage();
    await deniedPage.goto(link);
    await expect(deniedPage.getByRole("heading", { name: `Comanda ${number}` })).toBeVisible();
    // o clique pode chegar antes de a página hidratar e se perder: repete até o aviso aparecer
    await expect(async () => {
      await deniedPage.getByRole("button", { name: "Permitir localização e continuar" }).click();
      await expect(deniedPage.locator(".cmd-alert")).toContainText(/permitir a localiza/i, { timeout: 3000 });
    }).toPass({ timeout: 25_000 });
    await denied.close();

    const far = await browser.newContext({ ...mobile, permissions: ["geolocation"], geolocation: { latitude: -23.4, longitude: -46.8 } });
    const farPage = await far.newPage();
    await farPage.goto(link);
    await farPage.getByRole("button", { name: "Permitir localização e continuar" }).click();
    await expect(farPage.locator(".cmd-alert")).toContainText(/longe da loja/i);
    await far.close();

    const customerContext = await browser.newContext({ ...mobile, permissions: ["geolocation"], geolocation: { ...store, accuracy: 15 } });
    const customer = await customerContext.newPage();
    await customer.goto(link);
    await customer.getByRole("button", { name: "Permitir localização e continuar" }).click();
    await expect(customer.getByText(/Olá,/)).toContainText("Cliente");
    const row = customer.locator("article.cmd-item", { hasText: product });
    await expect(row).toBeVisible();
    await expect(customer.getByText("Carta avulsa")).toHaveCount(0); // só o que está no cardápio
    await row.getByRole("button", { name: `Adicionar ${product}` }).click();
    await row.getByRole("button", { name: `Adicionar ${product}` }).click();
    await customer.getByRole("button", { name: /Revisar pedido/ }).click();
    await customer.getByRole("button", { name: "Enviar pedido" }).click();
    await expect(customer.locator(".cmd-ok")).toContainText("Pedido enviado");
    await expect(customer.getByText("2× " + product)).toBeVisible();
    await expect(customer.locator(".cmd-total strong")).toHaveText(/18,00/);

    // 4. o balcão vê o pedido, marca como entregue e cobra a conta no PDV
    await page.goto(`/admin/comandas/${comandaId}`);
    const orders = page.getByRole("region", { name: "Pedidos" });
    await expect(orders.getByText("Pedido do cliente")).toBeVisible();
    await expect(orders.getByText("2× " + product)).toBeVisible();
    await page.getByRole("button", { name: "Marcar entregue" }).click();
    await expect(page.getByText("Pedido marcado como entregue.").or(page.locator(".order-card.is-delivered")).first()).toBeVisible();
    await page.getByRole("link", { name: "Cobrar no PDV" }).click();
    await expect(page).toHaveURL(/\/pdv\?comanda=/);
    await expect(page.getByText(`Cobrando a comanda ${number}`)).toBeVisible();
    await expect(page.getByPlaceholder("Nome, SKU ou código de barras")).toHaveCount(0); // o carrinho é a conta, só leitura
    await page.getByRole("button", { name: /Finalizar venda/ }).click();
    const sale = page.waitForResponse((response) => response.url().endsWith("/api/sales"));
    await page.getByRole("button", { name: "Confirmar venda" }).click();
    expect((await sale).status()).toBe(201);
    await expect(page.getByText("Venda concluída")).toBeVisible();

    // 5. ao fechar, o sistema oferece completar o cadastro provisório
    await expect(page.getByText("Complete o cadastro de Cliente E2E")).toBeVisible();
    await page.getByLabel("Telefone").fill("11988887777");
    await page.getByRole("button", { name: "Salvar cadastro completo" }).click();
    await expect(page.getByText("Cadastro completo.")).toBeVisible();
    await page.locator("section", { hasText: "Venda concluída" }).getByRole("link", { name: "Voltar às comandas" }).click();
    await expect(page.locator(".comanda-card.is-free").filter({ has: page.locator(".comanda-number", { hasText: new RegExp(`^${number}$`) }) })).toBeVisible();

    // 6. com a comanda fechada, o cliente não consegue mais pedir; a auditoria tem tudo
    await customer.reload();
    await expect(customer.getByRole("heading", { name: `Comanda ${number} fechada` })).toBeVisible();
    await customerContext.close();
    await page.goto("/admin/comandas/auditoria");
    const audit = page.locator("table");
    await expect(audit.getByText("Pedido do cliente").first()).toBeVisible();
    await expect(audit.getByText("Acesso barrado").first()).toBeVisible();
    await expect(audit.getByText("Localização recusada").first()).toBeVisible();
    await expect(audit.getByText("Fora do raio da loja").first()).toBeVisible();
    await expect(audit.getByText("Conta cobrada (comanda fechada)").first()).toBeVisible();
  });
  test("comandas: a configuração consegue pedir a localização mesmo chegando pelas abas do painel", async ({ browser, baseURL }) => {
    test.skip(!process.env.DATABASE_URL, "precisa do banco para pular as boas-vindas do acesso guiado");
    // A permissão de localização vale pelo cabeçalho da página carregada por inteiro: a aba Configurações tem de recarregar a página.
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    const adminId = (await db.query<{ id: string }>("SELECT id FROM users WHERE lower(email)=lower($1)", [adminEmail])).rows[0].id;
    await db.end();
    const context = await browser.newContext({ permissions: ["geolocation"], geolocation: { latitude: -23.55052, longitude: -46.633308, accuracy: 20 } });
    await context.addCookies([{ name: `coliseu_guide_${adminId.replace(/-/g, "").slice(0, 16)}`, value: "dismissed", url: baseURL! }]);
    const page = await context.newPage();
    await signIn(page, adminEmail, seedPassword);
    await page.goto("/admin/comandas");
    await page.getByRole("link", { name: "Configurações", exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/comandas\/configuracoes$/);
    await page.getByRole("button", { name: "Usar minha localização atual" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Localização preenchida" })).toBeVisible();
    await expect(page.getByLabel("Latitude")).toHaveValue(/^-23\.55/);
    await context.close();
  });
  test("pistola: vincula o código no cadastro, lança no PDV sem clicar e mostra a conta da comanda", async ({ page }) => {
    test.setTimeout(180_000);
    // A pistola é um teclado: digita depressa e aperta Enter.
    const scan = async (code: string) => { await page.keyboard.type(code, { delay: 4 }); await page.keyboard.press("Enter"); };
    const stamp = String(Date.now()).slice(-10);
    const name = `Produto Pistola ${stamp}`;
    const first = `789${stamp}`;
    const barcode = `200${stamp}`;
    const dialog = page.getByRole("dialog");
    const field = page.getByLabel("Código de barras vinculado");
    const notice = page.getByTestId("scan-notice");
    const items = page.locator(".badge-ok", { hasText: /itens$/ });
    await login(page, adminEmail, seedPassword);

    // 1. cadastro novo: o modal recebe a leitura e o código vai junto ao criar o produto
    await page.goto("/admin/products/new");
    await page.getByLabel("SKU").fill(`PIST-${stamp}`);
    await page.getByLabel("Nome", { exact: true }).fill(name);
    await page.getByLabel("Venda (R$)").fill("4,50");
    await page.getByLabel("Desconto máx. (%)").fill("50");
    await page.getByLabel("Estoque inicial").fill("30");
    await page.getByRole("button", { name: "Vincular código de barras" }).click();
    await expect(dialog.getByLabel("Código de barras")).toBeFocused();
    await scan(first);
    await expect(dialog).toHaveCount(0);
    await expect(field).toHaveValue(first);
    await expect(page).toHaveURL(/\/admin\/products\/new$/); // o Enter do modal não salvou o produto
    await page.getByRole("button", { name: "Criar produto" }).click();
    await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]{36}$/);
    await expect(field).toHaveValue(first);

    // 2. produto existente: trocar o código grava na hora
    await page.getByRole("button", { name: "Trocar código" }).click();
    await scan(barcode);
    await expect(page.getByText(`Código ${barcode} vinculado a ${name}.`)).toBeVisible();
    await page.reload();
    await expect(field).toHaveValue(barcode);

    // um segundo produto, com uma unidade só, para o limite de estoque no caixa
    const single = `201${stamp}`;
    await page.goto("/admin/products/new");
    await page.getByLabel("SKU").fill(`UNICO-${stamp}`);
    await page.getByLabel("Nome", { exact: true }).fill(`Item Unico ${stamp}`);
    await page.getByLabel("Venda (R$)").fill("2,00");
    await page.getByLabel("Estoque inicial").fill("1");
    await page.getByRole("button", { name: "Vincular código de barras" }).click();
    await scan(single);
    await expect(field).toHaveValue(single);
    await page.getByRole("button", { name: "Criar produto" }).click();
    await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]{36}$/);

    // 3. o mesmo código em outro produto é recusado, dizendo onde está
    await page.goto("/admin/products/new");
    await page.getByRole("button", { name: "Vincular código de barras" }).click();
    await scan(barcode);
    await expect(dialog.getByRole("alert")).toContainText(`já está no produto “${name}”`);
    await dialog.getByRole("button", { name: "Cancelar" }).click();
    await expect(field).toHaveValue("");

    // 4. PDV: a leitura lança sem clicar em nada, mesmo com o foco fora da busca
    await page.goto("/pdv");
    const search = page.getByPlaceholder("Nome, SKU ou código de barras");
    await expect(search).toBeEnabled();
    await scan(barcode);
    await expect(notice).toContainText(`${name} lançado na venda (1 no total)`);
    await page.getByRole("heading", { name: "Frente de caixa" }).click();
    await expect(search).not.toBeFocused();
    await scan(barcode);
    await scan(barcode); // em seguida, sem esperar a primeira voltar
    await expect(items).toHaveText("3 itens");
    // foco no "+": o Enter da pistola não pode apertar o botão
    const line = page.locator("article", { hasText: name });
    await line.locator("button").nth(1).click();
    await expect(items).toHaveText("4 itens");
    await scan(barcode);
    await expect(items).toHaveText("5 itens");
    // foco no desconto: a leitura não vira desconto
    const discount = line.getByLabel("Desconto %");
    await discount.fill("10");
    await discount.focus();
    await scan(barcode);
    await expect(items).toHaveText("6 itens");
    await expect(discount).toHaveValue("10");
    await scan("7899999999999");
    await expect(notice).toContainText("Código 7899999999999 não está vinculado a nenhum produto.");
    await expect(search).toHaveValue("");
    await expect(items).toHaveText("6 itens");
    // pagamento aberto: nada entra na venda
    await page.getByRole("button", { name: /Finalizar venda/ }).click();
    const total = await page.getByLabel("PIX").inputValue();
    await page.getByLabel("PIX").focus();
    await scan(barcode);
    await expect(page.getByText("Leitura ignorada")).toBeVisible();
    await expect(page.getByLabel("PIX")).toHaveValue(total);
    await page.locator("[data-overlay] header button").click();
    await expect(items).toHaveText("6 itens");
    // busca por nome continua valendo: o Enter escolhe o primeiro da lista
    await search.fill(name);
    await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();
    await search.press("Enter");
    await expect(items).toHaveText("7 itens");
    // sobrou texto digitado na busca: a leitura que vem em seguida vale sozinha
    await search.pressSequentially("xy", { delay: 150 });
    await page.waitForTimeout(150);
    await scan(barcode);
    await expect(items).toHaveText("8 itens");
    await expect(search).toHaveValue("");
    await line.locator("button").first().click();
    await expect(items).toHaveText("7 itens");

    // 5. comanda aberta pelo balcão, com dois itens
    const number = 1000 + Math.floor(Math.random() * 8000);
    await page.goto("/admin/comandas/cadastro");
    await page.getByLabel("Da comanda número").fill(String(number));
    await page.getByRole("button", { name: "Cadastrar", exact: true }).click();
    await expect(page.getByText("1 comanda(s) cadastrada(s).")).toBeVisible();
    await page.goto("/admin/comandas/qrcodes");
    await expect(page.locator(".qr-card").filter({ hasText: `${number}` }).locator(".qr-barcode svg")).toBeVisible();
    await page.goto("/admin/comandas");
    const card = page.locator(".comanda-card.is-free").filter({ has: page.locator(".comanda-number", { hasText: new RegExp(`^${number}$`) }) });
    await card.getByRole("button", { name: "Abrir" }).click();
    await page.getByRole("tab", { name: "Cadastro provisório" }).click();
    await page.getByLabel("Nome do cliente").fill("Cliente Pistola");
    await page.getByRole("button", { name: "Abrir comanda" }).click();
    await expect(page).toHaveURL(/\/admin\/comandas\/[0-9a-f-]{36}$/);
    const comandaId = page.url().split("/").pop()!;
    await page.getByRole("button", { name: "Lançar item" }).click();
    await dialog.getByLabel("Produto").fill(name);
    await dialog.getByRole("button", { name: new RegExp(name) }).click();
    await dialog.getByLabel("Quantidade").fill("2");
    await dialog.getByRole("button", { name: "Lançar na comanda" }).click();
    await expect(page.getByRole("region", { name: "Pedidos" })).toContainText(`2× ${name}`);

    // 6. no caixa: o cartão da comanda põe a conta na lista de itens, sem abrir janela, e a venda em andamento fica guardada
    await page.goto("/pdv");
    await expect(search).toBeEnabled();
    await expect(items).toHaveText("7 itens");
    await scan(`CMD${number}`);
    // o cartão lido deixa o caixa "lançando na comanda": o produto lido em seguida entra na conta dela, não na venda
    const mode = page.getByTestId("comanda-mode");
    await expect(mode).toContainText(`Lançando na comanda ${number}`);
    await expect(dialog).toHaveCount(0); // sem janela: a conta já está na lista
    await expect(notice).toContainText(`Comanda ${number} (Cliente Pistola): 2 itens`);
    // a lista do caixa passa a ser a conta da comanda (mesmo desenho dos itens da venda)
    const list = page.getByTestId("comanda-items");
    await expect(list).toContainText(`Itens da comanda ${number}`);
    await expect(list).toContainText(name);
    await expect(list.getByLabel(`Quantidade de ${name}`)).toHaveText("2");
    await expect(page.locator("aside")).toContainText(/9,00/);
    // "Ver conta" abre os detalhes, se precisar
    await mode.getByRole("button", { name: "Ver conta" }).click();
    await expect(dialog.getByRole("heading", { name: `Comanda ${number}` })).toBeVisible();
    await expect(dialog).toContainText("Cliente Pistola");
    await expect(dialog).toContainText(name);
    await expect(dialog).toContainText("2×");
    await expect(dialog).toContainText(/9,00/);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(mode).toBeVisible(); // fechar a janela da conta não encerra o modo
    await scan(barcode);
    await expect(notice).toContainText(`lançado na comanda ${number} (3 no total)`);
    await expect(list.getByLabel(`Quantidade de ${name}`)).toHaveText("3");
    await expect(items).toHaveText("3 itens"); // o contador acompanha a conta da comanda
    if (process.env.COMANDA_LINK_SECRET) {
      // o QR lido com o teclado em ABNT2: ":" vira "Ç" e "/" vira ";"
      const link = `https://pdv.exemplo.com.br/pedidos/${signComandaToken(comandaId, 1)}`;
      await scan(link.replace(/:/g, "Ç").replace(/\//g, ";"));
      await expect(notice).toContainText(`Comanda ${number} (Cliente Pistola): 3 itens`); // a conta já tem o item lançado pela leitura
      await expect(list.getByLabel(`Quantidade de ${name}`)).toHaveText("3");
      await expect(dialog).toHaveCount(0);
    }
    // Esc encerra o modo e a venda em andamento volta intacta
    await page.keyboard.press("Escape");
    await expect(mode).toHaveCount(0);
    await expect(items).toHaveText("7 itens");

    // 7. cobrar a comanda pelo resumo do caixa; depois de paga, a leitura avisa que está livre
    await scan(`CMD${number}`);
    await page.getByRole("button", { name: /Cobrar comanda/ }).click();
    await expect(page.getByText(`Cobrando a comanda ${number}`)).toBeVisible();
    await expect(items).toHaveText("3 itens");
    await scan(barcode);
    await expect(notice).toContainText(`só a conta da comanda ${number}`);
    await expect(items).toHaveText("3 itens");
    await page.getByRole("button", { name: /Finalizar venda/ }).click();
    const sale = page.waitForResponse((response) => response.url().endsWith("/api/sales"));
    await page.getByRole("button", { name: "Confirmar venda" }).click();
    expect((await sale).status()).toBe(201);
    await expect(page.getByText("Venda concluída")).toBeVisible();
    await page.goto("/pdv");
    await expect(search).toBeEnabled();
    await scan(`CMD${number}`);
    await expect(notice).toContainText(`A comanda ${number} está livre`);
    await scan("CMD9999");
    await expect(notice).toContainText("Não existe a comanda 9999 nesta loja.");

    // 8. na tela de "Venda concluída", a próxima leitura já começa a venda seguinte
    await page.getByRole("button", { name: /Finalizar venda/ }).click();
    await page.getByRole("button", { name: "Confirmar venda" }).click();
    await expect(page.getByText("Venda concluída")).toBeVisible();
    await scan(barcode);
    await expect(page.getByText("Venda concluída")).toHaveCount(0);
    await expect(items).toHaveText("1 itens");
    // estoque acabou: avisa em vez de ignorar
    await scan(single);
    await expect(items).toHaveText("2 itens");
    await scan(single);
    await expect(notice).toContainText("só há 1 em estoque");
    await expect(items).toHaveText("2 itens");
  });
  test("caixa: bipa a comanda e em seguida os produtos, que entram na conta sem abrir a tela de lançar", async ({ page }) => {
    test.setTimeout(180_000);
    const scan = async (code: string) => { await page.keyboard.type(code, { delay: 4 }); await page.keyboard.press("Enter"); };
    const stamp = String(Date.now()).slice(-9);
    const number = 2000 + Math.floor(Math.random() * 7000);
    const first = { sku: `LAN-A-${stamp}`, name: `Produto Lançar A ${stamp}`, price: "7,00" };
    const second = { sku: `LAN-B-${stamp}`, name: `Produto Lançar B ${stamp}`, price: "3,00" };
    const notice = page.getByTestId("scan-notice");
    const items = page.locator(".badge-ok", { hasText: /itens$/ });
    const mode = page.getByTestId("comanda-mode");
    await login(page, adminEmail, seedPassword);

    for (const product of [first, second]) {
      await page.goto("/admin/products/new");
      await page.getByLabel("SKU").fill(product.sku);
      await page.getByLabel("Nome", { exact: true }).fill(product.name);
      await page.getByLabel("Venda (R$)").fill(product.price);
      await page.getByLabel("Estoque inicial").fill("40");
      await page.getByRole("button", { name: "Criar produto" }).click();
      await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]{36}$/);
    }

    // a comanda é cadastrada e aberta para um cliente
    await page.goto("/admin/comandas/cadastro");
    await page.getByLabel("Da comanda número").fill(String(number));
    await page.getByRole("button", { name: "Cadastrar", exact: true }).click();
    await expect(page.getByText("1 comanda(s) cadastrada(s).")).toBeVisible();
    await page.goto("/admin/comandas");
    await page.locator(".comanda-card.is-free").filter({ has: page.locator(".comanda-number", { hasText: new RegExp(`^${number}$`) }) }).getByRole("button", { name: "Abrir" }).click();
    await page.getByRole("tab", { name: "Cadastro provisório" }).click();
    await page.getByLabel("Nome do cliente").fill("Cliente do Caixa");
    await page.getByRole("button", { name: "Abrir comanda" }).click();
    await expect(page).toHaveURL(/\/admin\/comandas\/[0-9a-f-]{36}$/);
    const comandaId = page.url().split("/").pop()!;

    // no caixa: bipa o cartão com o número em quatro dígitos (0010 = comanda 10) e em seguida os produtos
    await page.goto("/pdv");
    await expect(page.getByPlaceholder("Nome, SKU ou código de barras")).toBeEnabled();
    await scan(String(number).padStart(4, "0"));
    await expect(mode).toContainText(`Lançando na comanda ${number}`);
    await expect(mode).toContainText("Cliente do Caixa");
    await expect(page.getByRole("dialog")).toHaveCount(0); // a conta já está na lista, sem janela
    // a lista e o resumo do caixa passam a ser a conta da comanda (ainda vazia)
    const list = page.getByTestId("comanda-items");
    await expect(list).toContainText(`Itens da comanda ${number}`);
    await expect(list).toContainText("ainda não tem itens");
    await expect(page.getByRole("button", { name: /Cobrar comanda/ })).toBeDisabled();
    await scan(first.sku);
    await expect(notice).toContainText(`${first.name} lançado na comanda ${number} (1 no total)`);
    await expect(list.locator("article")).toHaveCount(1);
    await expect(list.getByLabel(`Quantidade de ${first.name}`)).toHaveText("1");
    await scan(first.sku);
    await expect(notice).toContainText(`(2 no total)`);
    await expect(list.getByLabel(`Quantidade de ${first.name}`)).toHaveText("2");
    await scan(second.sku);
    await expect(notice).toContainText(`${second.name} lançado na comanda ${number} (1 no total)`);
    // o produto novo entra no fim da lista, como no carrinho
    await expect(list.locator("article").nth(0)).toContainText(first.name);
    await expect(list.locator("article").nth(1)).toContainText(second.name);
    await expect(list.locator("article").nth(1)).toContainText(/3,00/);
    await expect(items).toHaveText("3 itens");
    await expect(mode).toContainText(/17,00/); // 2 × 7,00 + 3,00: o aviso acompanha a conta
    await expect(page.locator("aside")).toContainText(/17,00/); // e o resumo também
    await expect(page.getByRole("button", { name: /Cobrar comanda/ })).toBeEnabled();

    // na comanda: um pedido do balcão só, com as duas linhas
    await page.goto(`/admin/comandas/${comandaId}`);
    const orders = page.getByRole("region", { name: "Pedidos" });
    await expect(orders.locator(".order-card")).toHaveCount(1);
    await expect(orders).toContainText(`2× ${first.name}`);
    await expect(orders).toContainText(`1× ${second.name}`);

    // sem a comanda ativa, o produto lido volta a entrar na venda; ler o cartão de novo ativa, e Esc encerra
    await page.goto("/pdv");
    await expect(page.getByPlaceholder("Nome, SKU ou código de barras")).toBeEnabled();
    await expect(mode).toHaveCount(0);
    await scan(first.sku);
    await expect(items).toHaveText("1 itens");
    await scan(`CMD${number}`);
    await expect(mode).toBeVisible();
    // a lista mostra a conta que a comanda já tinha, e a venda em andamento fica guardada
    await expect(list.getByLabel(`Quantidade de ${first.name}`)).toHaveText("2");
    await expect(list.getByLabel(`Quantidade de ${second.name}`)).toHaveText("1");
    await expect(page.locator("aside")).toContainText("A venda em andamento (1 itens) fica guardada");
    await page.keyboard.press("Escape"); // sai do modo
    await expect(mode).toHaveCount(0);
    await expect(items).toHaveText("1 itens"); // a venda voltou intacta
    await scan(second.sku);
    await expect(items).toHaveText("2 itens");
    await expect(notice).toContainText("lançado na venda");

    // cobrar a comanda direto do caixa (F4): abre a cobrança da conta, e pagar encerra a comanda
    await scan(`CMD${number}`);
    await expect(mode).toBeVisible(); // a leitura voltou: só então as teclas valem para a comanda
    await page.keyboard.press("F4");
    await expect(page.getByText(`Cobrando a comanda ${number}`)).toBeVisible();
    await page.getByRole("button", { name: /Finalizar venda/ }).click();
    await page.getByRole("button", { name: "Confirmar venda" }).click();
    await expect(page.getByText("Venda concluída")).toBeVisible();

    // o histórico guarda o atendimento: cobrado, com os itens, o total e a venda
    await page.goto(`/admin/comandas/historico?comanda=${comandaId}`);
    const history = page.getByRole("region", { name: "Atendimentos" });
    await expect(history.locator("tbody tr")).toHaveCount(1);
    const row = history.locator("tbody tr").first();
    await expect(row).toContainText("Cliente do Caixa");
    await expect(row).toContainText("Cobrada");
    await expect(row).toContainText(/17,00/);
    await row.getByText(/3 itens/).click();
    await expect(row).toContainText(`2× ${first.name}`);
    await expect(row).toContainText(`1× ${second.name}`);
    // da comanda para a venda e de volta
    await row.getByRole("link", { name: /VEN-/ }).click();
    await expect(page.getByText(`Cobrança da comanda ${number}`)).toBeVisible();
  });

  test("comanda: lançar item pela tela digitando ou lendo o código e Enter, sem clicar no produto da lista", async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = String(Date.now()).slice(-9);
    const number = 2000 + Math.floor(Math.random() * 7000);
    const product = { sku: `ENT-${stamp}`, name: `Produto Enter ${stamp}` };
    const dialog = page.getByRole("dialog");
    await login(page, adminEmail, seedPassword);

    await page.goto("/admin/products/new");
    await page.getByLabel("SKU").fill(product.sku);
    await page.getByLabel("Nome", { exact: true }).fill(product.name);
    await page.getByLabel("Venda (R$)").fill("5,00");
    await page.getByLabel("Estoque inicial").fill("20");
    await page.getByRole("button", { name: "Criar produto" }).click();
    await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]{36}$/);

    await page.goto("/admin/comandas/cadastro");
    await page.getByLabel("Da comanda número").fill(String(number));
    await page.getByRole("button", { name: "Cadastrar", exact: true }).click();
    await expect(page.getByText("1 comanda(s) cadastrada(s).")).toBeVisible();
    await page.goto("/admin/comandas");
    await page.locator(".comanda-card.is-free").filter({ has: page.locator(".comanda-number", { hasText: new RegExp(`^${number}$`) }) }).getByRole("button", { name: "Abrir" }).click();
    await page.getByRole("tab", { name: "Cadastro provisório" }).click();
    await page.getByLabel("Nome do cliente").fill("Cliente do Enter");
    await page.getByRole("button", { name: "Abrir comanda" }).click();
    await expect(page).toHaveURL(/\/admin\/comandas\/[0-9a-f-]{36}$/);
    const orders = page.getByRole("region", { name: "Pedidos" });

    // o código (ou SKU) e Enter: lança sozinho, sem clicar no produto da lista
    await page.getByRole("button", { name: "Lançar item" }).click();
    await dialog.getByLabel("Produto").fill(product.sku);
    await dialog.getByLabel("Produto").press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(orders).toContainText(`1× ${product.name}`);

    // texto que não é de nenhum produto: mensagem clara, não o erro de validação
    await page.getByRole("button", { name: "Lançar item" }).click();
    await dialog.getByLabel("Produto").fill("não existe aqui");
    await dialog.getByLabel("Produto").press("Enter");
    await expect(dialog.getByRole("alert")).toContainText("Nenhum produto encontrado");
    await expect(dialog.getByRole("alert")).not.toContainText(/Product ?Id/i);

    // pelo nome, quando só um produto tem
    await dialog.getByLabel("Produto").fill(product.name);
    await dialog.getByLabel("Produto").press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(orders.locator(".order-card")).toHaveCount(2);
  });

  test("premiação: lê os produtos, dá baixa no estoque e não gera venda nem financeiro", async ({ page }) => {
    test.setTimeout(180_000);
    const scan = async (code: string) => { await page.keyboard.type(code, { delay: 4 }); await page.keyboard.press("Enter"); };
    const stamp = String(Date.now()).slice(-10);
    const name = `Prêmio E2E ${stamp}`;
    const barcode = `205${stamp}`;
    const notice = page.getByTestId("scan-notice");
    await login(page, adminEmail, seedPassword);

    await page.goto("/admin/products/new");
    await page.getByLabel("SKU").fill(`PREMIO-${stamp}`);
    await page.getByLabel("Nome", { exact: true }).fill(name);
    await page.getByLabel("Custo (R$)").fill("12,50");
    await page.getByLabel("Venda (R$)").fill("30,00");
    await page.getByLabel("Estoque inicial").fill("5");
    await page.getByRole("button", { name: "Vincular código de barras" }).click();
    await scan(barcode);
    await page.getByRole("button", { name: "Criar produto" }).click();
    await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]{36}$/);

    await page.goto("/admin/premiacoes");
    const reason = page.getByLabel("Para quê é a premiação?");
    await expect(reason).toBeVisible();
    await expect(page.getByPlaceholder("Leia o código de barras ou digite o nome")).toBeFocused();
    // código que não é de nenhum produto
    await scan("7899999999999");
    await expect(notice).toContainText("não está vinculado a nenhum produto");
    await scan(barcode);
    await expect(notice).toContainText(`${name} na lista (1)`);
    await scan(barcode);
    await expect(notice).toContainText(`${name} na lista (2)`);
    await expect(page.getByLabel(`Quantidade de ${name}`)).toHaveText("2");
    await expect(page.getByText("2 unidade(s)", { exact: true }).first()).toBeVisible();
    // sem motivo, não dá baixa
    await page.getByRole("button", { name: "Dar baixa no estoque" }).click();
    await expect(page.locator("aside").getByRole("alert")).toContainText("pelo menos 5 letras");
    await reason.fill("Torneio E2E de sábado");

    // o limite é o estoque: 5 no total; a sexta leitura é recusada
    for (let units = 3; units <= 5; units++) {
      await scan(barcode);
      await expect(notice).toContainText(`${name} na lista (${units})`); // espera cada leitura voltar, como no ritmo de quem bipa
    }
    await expect(page.getByLabel(`Quantidade de ${name}`)).toHaveText("5");
    await scan(barcode);
    await expect(notice).toContainText("só há 5 em estoque");

    page.once("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Dar baixa no estoque" }).click();
    const done = page.getByTestId("prize-done");
    await expect(done).toContainText("Premiação registrada: Torneio E2E de sábado");
    await expect(done).toContainText("5 unidade(s) baixada(s) do estoque, custo de R$");
    await expect(done).toContainText(/62,50/); // 5 × 12,50
    // histórico da loja
    await expect(page.getByRole("region", { name: "Histórico de premiações" })).toContainText(`5× ${name}`);

    // o estoque zerou e a movimentação aparece com o tipo "Premiação"
    await page.goto(`/admin/stock?q=${encodeURIComponent(name)}`);
    await expect(page.getByRole("row", { name: new RegExp(name) })).toContainText("Sem estoque");
    await page.goto(`/admin/stock?tab=movimentos&q=${encodeURIComponent(name)}`);
    const movement = page.getByRole("row", { name: new RegExp(`${name}.*Premiação`) });
    await expect(movement).toContainText("-5");
    await expect(movement).toContainText("Premiação: Torneio E2E de sábado");

    // não é venda: o produto não tem venda nenhuma
    await page.goto("/admin/sales");
    await expect(page.getByText(name)).toHaveCount(0);

    // e já está sem estoque: ler de novo é recusado
    await page.goto("/admin/premiacoes");
    await expect(page.getByPlaceholder("Leia o código de barras ou digite o nome")).toBeFocused(); // a tela já carregou: sem isso o primeiro dígito se perde
    await scan(barcode);
    await expect(notice).toContainText("está sem estoque nesta loja");
  });
  test("menu lateral: o administrador esconde atalhos da loja e restaura o menu completo", async ({ page }) => {
    await login(page, adminEmail, seedPassword);
    const sidebar = page.getByRole("complementary", { name: "Navegação principal" });
    try {
      await page.goto("/admin/menu");
      await expect(page.getByRole("heading", { name: "Menu lateral" })).toBeVisible();
      // o atalho do próprio menu e a segurança da conta não podem sair
      await expect(page.getByLabel(/^Menu lateral/)).toBeDisabled();
      await expect(page.getByLabel(/^Minha segurança/)).toBeDisabled();
      await page.getByLabel("Etiquetas", { exact: true }).uncheck();
      await page.getByLabel("Impressoras", { exact: true }).uncheck();
      await page.getByRole("button", { name: "Salvar menu" }).click();
      await expect(page.getByText("Menu salvo: 2 atalho(s) escondido(s)")).toBeVisible();
      await page.goto("/admin");
      await expect(sidebar.getByRole("link", { name: "Produtos" })).toBeVisible();
      await expect(sidebar.getByRole("link", { name: "Etiquetas" })).toHaveCount(0);
      await expect(sidebar.getByRole("link", { name: "Impressoras" })).toHaveCount(0);
      await expect(sidebar.getByRole("link", { name: "Menu lateral" })).toBeVisible();
      // esconder o atalho não bloqueia a tela
      await page.goto("/admin/labels");
      await expect(page.getByRole("heading", { name: "Etiquetas" }).first()).toBeVisible();
      await expect(sidebar.getByRole("link", { name: "Etiquetas" })).toHaveCount(0);
      // e a escolha vale para a loja, não só para esta página: aparece marcada como escondida na tela do menu
      await page.goto("/admin/menu");
      await expect(page.getByLabel("Etiquetas", { exact: true })).not.toBeChecked();
      await expect(page.getByLabel("Produtos", { exact: true })).toBeChecked();
    } finally {
      await page.goto("/admin/menu");
      await page.getByRole("button", { name: "Restaurar menu completo" }).click();
      await expect(page.getByText("Menu completo restaurado.")).toBeVisible();
    }
    await page.goto("/admin");
    await expect(sidebar.getByRole("link", { name: "Etiquetas" })).toBeVisible();
    await expect(sidebar.getByRole("link", { name: "Impressoras" })).toBeVisible();
  });

  test("nota fiscal: confirma o lançamento no a pagar, dispensa a nota de transporte e ativa o produto com preço na entrada", async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = String(Date.now()).slice(-7);
    const cnpj = process.env.SEFAZ_CNPJ ?? "11222333000181";
    const saleNumber = Number(stamp);
    const transportNumber = saleNumber + 1;
    const sku = `E2ENF-${stamp}`;
    const name = `Produto Nota E2E ${stamp}`;
    const random = () => 0.5;
    const base = { emittedAt: new Date(), supplier: { name: `Fornecedor E2E ${stamp}`, cnpj: "12345678000195" }, recipient: { name: "Loja E2E", cnpj }, random };
    const venda = buildNfe({ ...base, number: saleNumber, items: [{ sku, name, ean: "SEM GTIN", unit: "UN", quantity: 3, unitCostCents: 1000 }], dueInDays: [30, 60] });
    const transporte = buildNfe({ ...base, number: transportNumber, items: [{ sku: `FRETE-${stamp}`, name: `Frete E2E ${stamp}`, ean: "SEM GTIN", unit: "UN", quantity: 1, unitCostCents: 500 }], dueInDays: [30] });
    await login(page, adminEmail, seedPassword);

    // importa as duas notas do mesmo fornecedor: nenhuma duplicata vai sozinha para o contas a pagar
    await page.goto("/admin/fiscal/integration");
    await page.locator('input[type="file"][name="files"]').setInputFiles([
      { name: "venda.xml", mimeType: "text/xml", buffer: Buffer.from(venda.xml) },
      { name: "transporte.xml", mimeType: "text/xml", buffer: Buffer.from(transporte.xml) },
    ]);
    await page.getByRole("button", { name: "Importar XMLs" }).click();
    await expect(page.getByText("2 importada(s), 0 duplicada(s) e 0 com erro")).toBeVisible({ timeout: 30_000 });

    await page.goto("/admin/finance");
    await expect(page.getByTestId("pending-launch")).toContainText("aguardam a confirmação do lançamento");
    await expect(page.getByRole("link", { name: new RegExp(`Ver NF-e ${saleNumber}\\b`) })).toHaveCount(0);

    await page.goto(`/admin/fiscal?q=${saleNumber}`);
    const row = page.getByRole("row").filter({ has: page.getByRole("cell", { name: new RegExp(`^${saleNumber} Série`) }) });
    await expect(row).toContainText("Aguardando confirmação");
    await row.getByRole("link", { name: "Detalhes" }).click();
    await expect(page.getByRole("heading", { name: new RegExp(`Nota ${saleNumber}`) })).toBeVisible();
    await expect(page.getByText("Lançamento pendente")).toBeVisible();
    const panel = page.getByTestId("launch-panel");
    await expect(panel).toContainText("ainda NÃO está no contas a pagar");
    await expect(panel).toContainText("Total das duplicatas");
    await expect(panel).toContainText(/30,00/);

    // dar entrada: o preço de venda e o ativo são escolhidos na própria conferência
    await page.getByRole("button", { name: "Dar entrada no estoque" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel(`Preço de venda de ${name}`)).toBeVisible();
    await expect(dialog.getByLabel(`Ativar ${name}`)).not.toBeChecked(); // produto novo começa inativo
    await dialog.getByLabel(`Ativar ${name}`).check();
    await dialog.getByRole("button", { name: "Confirmar conferência" }).click();
    await expect(page.getByText("Informe o preço de venda").first()).toBeVisible(); // ativar sem preço não passa
    await dialog.getByLabel(`Preço de venda de ${name}`).fill("25,00");
    await expect(dialog).toContainText(/margem 60/); // (25 − 10) ÷ 25
    await dialog.getByRole("button", { name: "Confirmar conferência" }).click();
    await expect(page.getByText("1 item(ns) lançado(s) no estoque")).toBeVisible();

    // confirmar o lançamento: só agora as duplicatas entram no contas a pagar
    await panel.getByRole("button", { name: "Confirmar lançamento" }).click();
    await expect(page.getByText("Lançamento confirmado: 2 duplicata(s)")).toBeVisible();
    await expect(page.getByTestId("launch-panel")).toHaveCount(0);
    await expect(page.getByText("Lançada no a pagar")).toBeVisible();
    await expect(page.getByRole("row", { name: /Aberta/ })).toHaveCount(2);

    // a nota de transporte não vai para o a pagar: o motivo é obrigatório e fica registrado
    await page.goto(`/admin/fiscal?q=${transportNumber}`);
    await page.getByRole("row").filter({ has: page.getByRole("cell", { name: new RegExp(`^${transportNumber} Série`) }) }).getByRole("link", { name: "Detalhes" }).click();
    await expect(page.getByTestId("launch-panel")).toContainText("ainda NÃO está no contas a pagar");
    await page.getByRole("button", { name: "Não lançar no a pagar" }).click();
    const reason = page.getByRole("dialog");
    await reason.getByLabel("Motivo").fill("Nota de transporte: o valor já está na nota de venda");
    await reason.getByRole("button", { name: "Não lançar", exact: true }).click();
    await expect(page.getByText("Nota marcada como não lançada no contas a pagar.")).toBeVisible();
    await expect(page.getByTestId("launch-panel")).toContainText("Motivo: Nota de transporte: o valor já está na nota de venda");
    await expect(page.getByText("Não lançada no a pagar")).toBeVisible();

    // financeiro: só a nota de venda está no a pagar
    await page.goto(`/admin/finance?q=${saleNumber}`);
    await expect(page.getByRole("link", { name: new RegExp(`Ver NF-e ${saleNumber}\\b`) }).first()).toBeVisible();
    await page.goto(`/admin/finance?q=${transportNumber}`);
    await expect(page.getByRole("link", { name: new RegExp(`Ver NF-e ${transportNumber}\\b`) })).toHaveCount(0);

    // o produto entrou ativo e com o preço escolhido, e a venda dele já funciona no PDV
    await page.goto(`/admin/products?q=${encodeURIComponent(name)}`);
    const product = page.locator("tbody tr", { hasText: name });
    await expect(product).toContainText(/25,00/);
    await expect(product).toContainText("Ativo");
    await page.goto("/pdv");
    const search = page.getByPlaceholder("Nome, SKU ou código de barras");
    await expect(search).toBeEnabled();
    await search.fill(name);
    await expect(page.getByRole("button", { name: new RegExp(name) })).toBeVisible();
  });

  test("PDV: desconto em dinheiro em produto sem desconto cadastrado fica como forçado, na auditoria e no relatório de produtos vendidos", async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = String(Date.now()).slice(-9);
    const sku = `DESC-${stamp}`;
    const name = `Produto Desconto ${stamp}`;
    await login(page, adminEmail, seedPassword);

    await page.goto("/admin/products/new");
    await page.getByLabel("SKU").fill(sku);
    await page.getByLabel("Nome", { exact: true }).fill(name);
    await page.getByLabel("Custo (R$)").fill("8,00");
    await page.getByLabel("Venda (R$)").fill("20,00");
    await page.getByLabel("Estoque inicial").fill("10");
    await page.getByRole("button", { name: "Criar produto" }).click();
    await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]{36}$/);

    await page.goto("/pdv");
    const search = page.getByPlaceholder("Nome, SKU ou código de barras");
    await expect(search).toBeEnabled();
    await search.fill(sku);
    await page.getByRole("button", { name: new RegExp(name) }).first().click();
    const line = page.locator("article", { hasText: name });
    // em porcentagem, passar do limite (0%) já avisa
    const percent = line.getByLabel(`Desconto % de ${name}`);
    await percent.fill("5");
    await expect(line).toContainText("desconto forçado");
    await line.getByRole("button", { name: "R$", exact: true }).click(); // troca para dinheiro mantendo o valor: 5% de 20,00 = 1,00
    const money = line.getByLabel(`Desconto R$ de ${name}`);
    await expect(money).toHaveValue("1,00");
    await money.fill("3,00");
    await expect(line).toContainText("Acima do limite deste produto (0%): desconto forçado, de");
    await expect(page.locator("aside")).toContainText(/Descontos\s*- R\$\s*3,00/);
    await expect(page.locator("aside")).toContainText(/17,00/);

    await page.getByRole("button", { name: /Finalizar venda/ }).click();
    await page.getByLabel("PIX").fill("17,00");
    const saleResponse = page.waitForResponse((response) => response.url().endsWith("/api/sales"));
    await page.getByRole("button", { name: "Confirmar venda" }).click();
    const sale = await saleResponse;
    expect(sale.status()).toBe(201);
    const { id: saleId, discountCents, totalCents } = await sale.json();
    expect({ discountCents, totalCents }).toEqual({ discountCents: 300, totalCents: 1700 });
    await expect(page.getByText("Venda concluída")).toBeVisible();

    // auditoria: o desconto forçado fica registrado com quem fez e o que foi
    await page.goto(`/admin/audit?action=SALE_DISCOUNT_FORCED&q=${saleId}`);
    const audit = page.locator("details.audit-row").first();
    await expect(audit).toContainText("SALE_DISCOUNT_FORCED");
    await audit.locator("summary").click();
    await expect(audit).toContainText(name);
    await expect(audit).toContainText('"discountCents": 300');
    await expect(audit).toContainText('"informedBy": "CASH"');

    // a venda marca o desconto forçado na lista e no detalhe
    await page.goto("/admin/sales");
    await expect(page.locator("tbody tr").first()).toContainText("Desconto forçado");
    await page.goto(`/admin/sales/${saleId}`);
    await expect(page.getByText("Desconto forçado (acima do limite do produto)")).toBeVisible();

    // produtos vendidos: unidades, faturamento, custo, lucro e margem
    await page.goto(`/admin/sales?view=products&product=${sku}`);
    await expect(page.getByRole("heading", { name: "Vendas" })).toBeVisible();
    const sold = page.getByRole("region", { name: "Produtos vendidos", exact: true }).locator("tbody tr");
    await expect(sold).toHaveCount(1);
    await expect(sold).toContainText(name);
    await expect(sold).toContainText(/17,00/); // faturamento, já com o desconto
    await expect(sold).toContainText(/8,00/);  // custo
    await expect(sold).toContainText(/9,00/);  // lucro
    await expect(sold).toContainText("52,9%"); // 9 ÷ 17
    await expect(page.getByRole("region", { name: "Resumo dos produtos vendidos" })).toContainText("Lucro");
    // ordenar por margem não quebra a tela
    await page.getByRole("link", { name: "Maior margem" }).click();
    await expect(page).toHaveURL(/sort=margin/);
    await expect(sold).toHaveCount(1);
  });

  test("produtos: define o mesmo preço para vários de uma vez; jogador provisório mostra a exclusão e protege quem está com comanda aberta", async ({ page }) => {
    test.setTimeout(150_000);
    const stamp = String(Date.now()).slice(-9);
    const number = 2000 + Math.floor(Math.random() * 7000);
    await login(page, adminEmail, seedPassword);
    for (const letter of ["A", "B"]) {
      await page.goto("/admin/products/new");
      await page.getByLabel("SKU").fill(`LOTE-${stamp}-${letter}`);
      await page.getByLabel("Nome", { exact: true }).fill(`Lote ${stamp} ${letter}`);
      await page.getByLabel("Venda (R$)").fill("5,00");
      await page.getByRole("button", { name: "Criar produto" }).click();
      await expect(page).toHaveURL(/\/admin\/products\/[0-9a-f-]{36}$/);
    }
    await page.goto(`/admin/products?q=${encodeURIComponent(`Lote ${stamp}`)}`);
    const rows = page.locator("tbody tr");
    await expect(rows).toHaveCount(2);
    await page.getByLabel("Marcar todos os produtos da página").check();
    await page.getByLabel("Preço de venda (R$)").fill("12,50");
    await page.getByRole("button", { name: "Aplicar aos selecionados" }).click();
    await expect(page.getByText("2 de 2 produto(s) atualizado(s).")).toBeVisible();
    await expect(rows.nth(0)).toContainText(/12,50/);
    await expect(rows.nth(1)).toContainText(/12,50/);
    // sem marcar nada, não aplica
    await page.getByLabel("Marcar todos os produtos da página").uncheck();
    await page.getByLabel("Preço de venda (R$)").fill("99,00");
    await page.getByRole("button", { name: "Aplicar aos selecionados" }).click();
    await expect(page.getByText("Selecione pelo menos um produto.")).toBeVisible();

    // cadastro provisório criado pela comanda
    await page.goto("/admin/comandas/cadastro");
    await page.getByLabel("Da comanda número").fill(String(number));
    await page.getByRole("button", { name: "Cadastrar", exact: true }).click();
    await expect(page.getByText("1 comanda(s) cadastrada(s).")).toBeVisible();
    await page.goto("/admin/comandas");
    await page.locator(".comanda-card.is-free").filter({ has: page.locator(".comanda-number", { hasText: new RegExp(`^${number}$`) }) }).getByRole("button", { name: "Abrir" }).click();
    await page.getByRole("tab", { name: "Cadastro provisório" }).click();
    await page.getByLabel("Nome do cliente").fill(`Provisório ${stamp}`);
    await page.getByRole("button", { name: "Abrir comanda" }).click();
    await expect(page).toHaveURL(/\/admin\/comandas\/[0-9a-f-]{36}$/);
    await page.goto(`/admin/players?q=${encodeURIComponent(`Provisório ${stamp}`)}`);
    const player = page.locator("tbody tr", { hasText: `Provisório ${stamp}` });
    await expect(player).toContainText("Provisório");
    await player.getByRole("button", { name: "Excluir" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Excluir cadastro" }).click();
    await expect(page.getByRole("dialog")).toContainText("comanda aberta");
    await expect(player).toBeVisible();
  });

  test("o administrador do sistema criado pelo script, sem lojista, entra direto no painel do sistema", async ({ page }) => {
    test.skip(!process.env.DATABASE_URL, "precisa acessar o banco para criar o usuário pelo script");
    const email = `sistema-${Date.now()}@e2e.test`;
    const password = "SenhaDoSistema-2026";
    const env = { ...process.env, MIGRATION_DATABASE_URL: "", PLATFORM_ADMIN_PASSWORD: password };
    execFileSync(process.execPath, ["scripts/platform-admin.mjs", `--email=${email}`, "--create", "--name=Dono do Sistema E2E", "--apply"], { env, stdio: "pipe" });
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    try {
      await login(page, email, password);
      await expect(page).toHaveURL(/\/plataforma/);
      await expect(page.getByRole("heading", { name: "Lojistas", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Minha loja" })).toHaveCount(0);
      await page.goto("/admin");
      await expect(page).toHaveURL(/\/plataforma/);
      await page.goto("/pdv");
      await expect(page).toHaveURL(/\/plataforma/);
    } finally {
      await db.query("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email=$1)", [email]);
      await db.query("DELETE FROM users WHERE email=$1", [email]);
      await db.end();
    }
  });
});
