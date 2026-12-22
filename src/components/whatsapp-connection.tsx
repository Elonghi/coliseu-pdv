"use client";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { CheckCircle2, LogOut, QrCode, RefreshCw, Smartphone } from "lucide-react";
import { Badge, type Tone } from "@/components/ui";
import { formatPhone } from "@/modules/whatsapp/phone";
import { whatsappConnectAction, whatsappLogoutAction, whatsappRestartAction, whatsappStatusAction } from "@/modules/whatsapp/actions";
import type { ConnectionView } from "@/modules/whatsapp/platform";

const labels: Record<string, { tone: Tone; text: string }> = {
  open: { tone: "ok", text: "Conectado" },
  connecting: { tone: "warn", text: "Aguardando leitura do QR Code" },
  close: { tone: "danger", text: "Desconectado" },
  missing: { tone: "danger", text: "Ainda não conectado" },
  error: { tone: "danger", text: "Evolution API sem resposta" },
};

/* Conexão do número da plataforma. Consulta o estado a cada poucos segundos enquanto não está conectado; o QR Code do
 * WhatsApp vence em cerca de 40 segundos, então é renovado sozinho enquanto a tela espera a leitura. */
export function WhatsappConnection({ initial }: { initial: ConnectionView }) {
  const [view, setView] = useState(initial);
  const [qr, setQr] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok?: string; error?: string }>({});
  const [pending, start] = useTransition();
  const qrAt = useRef(0);

  const refresh = useCallback(async () => {
    const next = await whatsappStatusAction();
    setView(next);
    if (next.state === "open") setQr(null);
    return next;
  }, []);

  const requestQr = useCallback(async () => {
    const result = await whatsappConnectAction();
    if (result.error) { setNotice({ error: result.error }); return; }
    qrAt.current = Date.now();
    setQr(result.qr);
    if (result.state === "open") { setNotice({ ok: "O número já está conectado." }); await refresh(); }
  }, [refresh]);

  useEffect(() => {
    if (!view.configured) return;
    const waiting = qr !== null || view.state === "connecting";
    const timer = setInterval(async () => {
      const next = await refresh().catch(() => null);
      if (next && next.state !== "open" && qr && Date.now() - qrAt.current > 30_000) await requestQr().catch(() => undefined);
    }, waiting ? 3_000 : 20_000);
    return () => clearInterval(timer);
  }, [view.configured, view.state, qr, refresh, requestQr]);

  if (!view.configured) {
    return <div className="notice-error">A Evolution API não está configurada. No Coolify, confira as variáveis EVOLUTION_API_URL e EVOLUTION_API_KEY do app e do whatsapp-worker (o compose já traz os valores).</div>;
  }

  const badge = labels[view.state] ?? labels.close;
  return <div className="grid gap-4">
    <div className="flex flex-wrap items-center gap-3">
      <Badge tone={badge.tone} dot>{badge.text}</Badge>
      {view.state === "open" && view.number && <span className="flex items-center gap-1 text-sm text-gray-600"><Smartphone size={15}/>{formatPhone(view.number)}</span>}
      <span className="text-xs text-gray-500">Instância {view.instance}</span>
    </div>
    {view.error && <p className="notice-error">{view.error}</p>}
    {notice.ok && <p className="notice-ok">{notice.ok}</p>}
    {notice.error && <p className="notice-error">{notice.error}</p>}

    {view.state === "open"
      ? <p className="flex items-center gap-2 text-sm text-gray-700"><CheckCircle2 size={17} className="text-emerald-600"/>Os avisos estão saindo por este número.</p>
      : qr
        ? <div className="grid justify-items-start gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- imagem em base64 vinda da Evolution API */}
            <img src={qr} alt="QR Code para conectar o WhatsApp da plataforma" width={264} height={264} className="rounded-lg border bg-white p-2"/>
            <ol className="list-decimal pl-5 text-sm text-gray-700">
              <li>No celular do número da plataforma, abra o WhatsApp.</li>
              <li>Toque em <b>Mais opções</b> (ou Configurações) &gt; <b>Aparelhos conectados</b> &gt; <b>Conectar um aparelho</b>.</li>
              <li>Aponte a câmera para este QR Code. Ele se renova sozinho até ser lido.</li>
            </ol>
          </div>
        : <p className="text-sm text-gray-700">Enquanto o número estiver desconectado, os avisos ficam na fila (por até 24 horas) e saem assim que ele voltar.</p>}

    <div className="flex flex-wrap gap-2">
      {view.state !== "open" && <button type="button" className="btn btn-primary" disabled={pending} onClick={() => start(async () => { setNotice({}); await requestQr(); })}>
        <QrCode size={16}/>{qr ? "Gerar outro QR Code" : "Conectar (gerar QR Code)"}
      </button>}
      <button type="button" className="btn btn-ghost" disabled={pending} onClick={() => start(async () => { setNotice({}); await refresh(); })}><RefreshCw size={16}/>Atualizar</button>
      <button type="button" className="btn btn-ghost" disabled={pending} onClick={() => start(async () => { setNotice(await whatsappRestartAction()); await refresh(); })}><RefreshCw size={16}/>Reiniciar conexão</button>
      {view.state === "open" && <button type="button" className="btn btn-danger" disabled={pending} onClick={() => {
        if (!confirm("Desconectar o número da plataforma? Os avisos param até conectar de novo.")) return;
        start(async () => { setNotice(await whatsappLogoutAction()); setQr(null); await refresh(); });
      }}><LogOut size={16}/>Desconectar</button>}
    </div>
  </div>;
}
