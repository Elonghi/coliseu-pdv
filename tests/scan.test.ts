import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { barcodeProblem, comandaCode, createScanBuffer, looksLikeBarcode, mergeComandaItems, normalizeBarcode, parseScan } from "@/lib/scan";
import { signComandaToken } from "@/modules/comandas/token";

/* O que a pistola "digita" quando o computador está em ABNT2 e ela em teclado americano. */
const abnt2 = (text: string) => text.replace(/:/g, "Ç").replace(/\//g, ";").replace(/\?/g, ":");
const swapCase = (text: string) => text.replace(/[A-Za-zÇç]/g, (letter) => letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase());

describe("leitura da pistola", () => {
  let tokens: string[];
  beforeAll(() => {
    process.env.COMANDA_LINK_SECRET = "segredo-de-teste-das-comandas-0123456789abcdef";
    // vários ids: o token usa base64url, com "-" e "_" em parte deles
    tokens = Array.from({ length: 40 }, () => signComandaToken(randomUUID(), 1));
  });

  it("código de produto segue como veio, sem os espaços das pontas", () => {
    expect(parseScan("7894900011517")).toEqual({ kind: "code", code: "7894900011517" });
    expect(parseScan("  CAN-001 ")).toEqual({ kind: "code", code: "CAN-001" });
    expect(parseScan("   ")).toBeNull();
  });

  it("reconhece o código de barras do cartão da comanda, em qualquer caixa", () => {
    expect(comandaCode(12)).toBe("CMD0012");
    for (const typed of ["CMD0012", "cmd12", "CMD-12", "Cmd 0012"]) expect(parseScan(typed)).toEqual({ kind: "comanda-number", number: 12 });
    expect(parseScan("CMD0000")?.kind).toBe("code");
    expect(parseScan("CMDX12")?.kind).toBe("code");
  });

  it("reconhece o número da comanda em quatro dígitos, com zeros à frente", () => {
    for (const [typed, number] of [["0010", 10], ["0100", 100], ["0011", 11], ["0101", 101], ["0020", 20], ["0001", 1], ["9999", 9999]] as const) {
      expect(parseScan(typed), typed).toEqual({ kind: "comanda-digits", number, code: typed });
    }
    expect(parseScan(" 0010 ")).toEqual({ kind: "comanda-digits", number: 10, code: "0010" });
    // com outro tamanho segue como código (um SKU digitado, um EAN): só os quatro dígitos são o cartão
    for (const other of ["0000", "10", "010", "00010", "12345", "7894900011517", "00A1"]) expect(parseScan(other)?.kind, other).toBe("code");
  });

  it("reconhece o link do QR mesmo com o teclado trocando os sinais e com Caps Lock", () => {
    for (const token of tokens) {
      const link = `https://pdv.exemplo.com.br/pedidos/${token}`;
      for (const typed of [link, `http://127.0.0.1:3000/pedidos/${token}`, abnt2(link), swapCase(link), swapCase(abnt2(link))]) {
        expect(parseScan(typed), typed).toEqual({ kind: "comanda-link", token });
      }
    }
    expect(parseScan(`https://pdv.exemplo.com.br/pedidos/${tokens[0].slice(1)}`)?.kind).toBe("code");
    expect(parseScan("pedidos de booster")?.kind).toBe("code");
  });

  it("normaliza e confere o código que vai no produto", () => {
    expect(normalizeBarcode(" 7 894900 011517 ")).toBe("7894900011517");
    expect(normalizeBarcode(" AB 12 ")).toBe("AB 12");
    expect(normalizeBarcode("")).toBeNull();
    expect(normalizeBarcode(null)).toBeNull();
    expect(barcodeProblem("7894900011517")).toBeNull();
    expect(barcodeProblem("CMD0001")).toMatch(/comanda/);
    // quatro dígitos também pode ser um código curto de produto: continua permitido vincular
    expect(barcodeProblem("0010")).toBeNull();
    expect(barcodeProblem("1234")).toBeNull();
    expect(barcodeProblem(`https://x/pedidos/${tokens[0]}`)).toMatch(/comanda/);
    expect(barcodeProblem("9".repeat(65))).toMatch(/64/);
    expect(looksLikeBarcode("7894900011517")).toBe(true);
    expect(looksLikeBarcode("coca 2l")).toBe(false);
  });

  it("a lista da comanda no caixa mantém a ordem de chegada: o novo entra no fim e a quantidade atualiza no lugar", () => {
    const item = (productId: string, name: string, quantity: number, unitPriceCents = 1000) => ({ productId, name, quantity, unitPriceCents });
    const shown = [item("b", "Cerveja", 2), item("a", "Água", 1)]; // ordem de chegada, não a alfabética
    const fresh = [item("a", "Água", 1), item("b", "Cerveja", 3), item("c", "Carta", 1, 5000)]; // o servidor devolve por nome
    expect(mergeComandaItems(shown, fresh).map((line) => [line.name, line.quantity])).toEqual([["Cerveja", 3], ["Água", 1], ["Carta", 1]]);
    // quem saiu da conta sai da lista; o mesmo produto a outro preço é outra linha, no fim
    expect(mergeComandaItems(shown, [item("a", "Água", 1), item("b", "Cerveja", 1, 1200)]).map((line) => [line.name, line.unitPriceCents])).toEqual([["Água", 1000], ["Cerveja", 1200]]);
    // primeira leitura do cartão: vale a ordem do servidor
    expect(mergeComandaItems([], fresh)).toEqual(fresh);
    expect(mergeComandaItems(shown, [])).toEqual([]);
  });

  it("separa a rajada da pistola da digitação", () => {
    const buffer = createScanBuffer();
    const type = (text: string, start: number, gap: number) => {
      let at = start;
      for (const key of text) { buffer.push(key, at, 50); at += gap; }
      return at;
    };
    let end = type("789490", 1000, 8);
    expect(buffer.take(end, 50)).toBe("789490");
    // digitado à mão: cada tecla demora mais que o limite, sobra só a última, e o Enter vem depois
    end = type("coca", 5000, 180);
    expect(buffer.take(end, 50)).toBe("");
    // texto digitado devagar e depois a leitura: vale só a leitura
    type("ab", 9000, 200);
    end = type("123456", 10000, 5);
    expect(buffer.take(end, 50)).toBe("123456");
    // o Enter consome a sequência
    expect(buffer.take(end, 50)).toBe("");
  });
});
