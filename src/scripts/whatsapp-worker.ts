import "dotenv/config";
import { Pool } from "pg";
import { evolutionFromEnv } from "@/modules/whatsapp/evolution";
import { housekeeping, processEvents, runDailyJobs, sendPending } from "@/modules/whatsapp/worker";

/* Worker dos avisos pelo WhatsApp (serviço whatsapp-worker do compose). A cada 10 segundos: transforma os fatos novos em
 * mensagens, monta os avisos diários na hora certa e envia a fila pela Evolution API.
 *
 * Usa o dono do banco (DATABASE_URL, como o worker da SEFAZ), porque lê os fatos de todos os lojistas. Nunca APP_DATABASE_URL:
 * com o papel restrito, sem escopo de loja, o banco não mostraria nada. */
const connectionString = process.env.WHATSAPP_DATABASE_URL || process.env.DATABASE_URL;
if (!connectionString) { console.error("[WhatsApp] Falta DATABASE_URL."); process.exit(1); }
const db = new Pool({ connectionString, max: 4 });
const evolution = evolutionFromEnv();

let running = true;
process.on("SIGTERM", () => { running = false; });
process.on("SIGINT", () => { running = false; });
const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const stamp = () => new Date().toISOString();
const fail = (step: string, error: unknown) => console.error(`[WhatsApp] ${stamp()} ${step}: ${error instanceof Error ? error.message : error}`);

console.log(evolution ? "Worker de avisos pelo WhatsApp iniciado." : "Worker de avisos iniciado sem a Evolution API (EVOLUTION_API_URL/EVOLUTION_API_KEY): as mensagens ficam na fila.");
let lastState = "";
let lastCleanup = 0;
while (running) {
  try { const count = await processEvents(db); if (count) console.log(`[WhatsApp] ${stamp()} ${count} fato(s) tratado(s).`); } catch (error) { fail("fatos", error); }
  try { const count = await runDailyJobs(db); if (count) console.log(`[WhatsApp] ${stamp()} ${count} aviso(s) diário(s) na fila.`); } catch (error) { fail("avisos diários", error); }
  try {
    const result = await sendPending(db, evolution);
    const state = result.error ? `${result.state}: ${result.error}` : result.state;
    if (state !== lastState) {
      const label: Record<string, string> = { open: "conectado", connecting: "aguardando leitura do QR Code", close: "desconectado", missing: "instância ainda não criada (conecte pelo painel do sistema)", disabled: "integração desligada" };
      console.log(`[WhatsApp] ${stamp()} Número da plataforma: ${label[result.state] ?? state}${result.error ? ` (${result.error})` : ""}.`);
      lastState = state;
    }
    if (result.sent || result.failed) console.log(`[WhatsApp] ${stamp()} ${result.sent} enviada(s), ${result.failed} com falha.`);
  } catch (error) { fail("envio", error); }
  if (Date.now() - lastCleanup > 6 * 3_600_000) {
    try { await housekeeping(db); lastCleanup = Date.now(); } catch (error) { fail("limpeza", error); }
  }
  for (let elapsed = 0; running && elapsed < 10; elapsed++) await wait(1_000);
}
await db.end();
console.log("Worker de avisos pelo WhatsApp encerrado.");
