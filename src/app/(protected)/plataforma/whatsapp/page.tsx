import { MessageCircle } from "lucide-react";
import { Badge, DateTimeCell, EmptyState, PageHeader, StatCard, type Tone } from "@/components/ui";
import { WhatsappConnection } from "@/components/whatsapp-connection";
import { requirePlatformAdmin } from "@/modules/auth/session";
import { noticeLabel } from "@/modules/whatsapp/kinds";
import { connectionView, queueOverview } from "@/modules/whatsapp/platform";

export const dynamic = "force-dynamic";

const statusBadge: Record<string, { tone: Tone; label: string }> = {
  PENDING: { tone: "warn", label: "Na fila" },
  SENT: { tone: "ok", label: "Enviada" },
  FAILED: { tone: "danger", label: "Falhou" },
  EXPIRED: { tone: "neutral", label: "Expirou" },
};

/* Número da plataforma no WhatsApp: conectar pelo QR Code quando cair e acompanhar a fila de avisos de todos os lojistas. */
export default async function PlatformWhatsappPage() {
  await requirePlatformAdmin();
  const [connection, queue] = await Promise.all([connectionView(), queueOverview()]);
  return <div className="section-gap">
    <PageHeader eyebrow="Painel do sistema" title="WhatsApp da plataforma" description="O número que envia os avisos aos lojistas (Evolution API). Se ele cair, conecte de novo por aqui com o QR Code."/>

    <section className="card">
      <div className="panel-head"><div><h2 className="panel-title">Conexão</h2><p className="panel-desc">Use um celular com o WhatsApp do número da plataforma.</p></div></div>
      <div className="panel-body"><WhatsappConnection initial={connection}/></div>
    </section>

    <section className="grid gap-3 sm:grid-cols-4">
      <StatCard label="Na fila" value={queue.counts.PENDING ?? 0} hint="Aguardando envio"/>
      <StatCard label="Enviadas (24 h)" value={queue.counts.SENT ?? 0}/>
      <StatCard label="Com falha (24 h)" value={queue.counts.FAILED ?? 0} tone={(queue.counts.FAILED ?? 0) > 0 ? "danger" : undefined}/>
      <StatCard label="Contatos ativos" value={queue.contacts.total} hint={`${queue.contacts.accounts} lojista(s)`}/>
    </section>

    <section className="card">
      <div className="panel-head"><div><h2 className="panel-title">Últimas mensagens</h2><p className="panel-desc">As 40 mais recentes de todos os lojistas. O texto não aparece aqui: é do lojista.</p></div></div>
      {queue.recent.length ? <div className="table-wrap"><table>
        <thead><tr><th>Quando</th><th>Lojista</th><th>Aviso</th><th>Situação</th><th>Tentativas</th></tr></thead>
        <tbody>{queue.recent.map((message) => {
          const badge = statusBadge[message.status] ?? { tone: "neutral" as Tone, label: message.status };
          return <tr key={message.id}>
            <td><DateTimeCell value={message.created_at}/></td>
            <td>{message.account_name}</td>
            <td>{noticeLabel(message.kind)}</td>
            <td><Badge tone={badge.tone} dot>{badge.label}</Badge>{message.error && <small className="block text-red-700">{message.error}</small>}</td>
            <td>{message.attempts}</td>
          </tr>;
        })}</tbody>
      </table></div> : <EmptyState icon={MessageCircle} title="Nenhuma mensagem ainda" description="Os lojistas cadastram os contatos em Configurações > Avisos no WhatsApp."/>}
    </section>
  </div>;
}
