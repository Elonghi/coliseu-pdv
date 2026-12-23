import { BellRing, MessageCircle, Pencil, Plus, Send, Trash2, Zap } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { Modal } from "@/components/modal";
import { Badge, DateTimeCell, EmptyState, PageHeader, type Tone } from "@/components/ui";
import { pool } from "@/db";
import { requireUser } from "@/modules/auth/session";
import { createContactAction, deleteContactAction, resendFailedAction, resendMessageAction, sendPayablesNowAction, sendSalesNowAction, testContactAction, toggleContactAction, updateContactAction } from "@/modules/whatsapp/actions";
import { noticeLabel, noticeOptions } from "@/modules/whatsapp/kinds";
import { formatPhone } from "@/modules/whatsapp/phone";
import { listContacts, platformConnection, recentMessages, resendableCount, type ContactRow } from "@/modules/whatsapp/service";

export const dynamic = "force-dynamic";

const statusBadge: Record<string, { tone: Tone; label: string }> = {
  PENDING: { tone: "warn", label: "Na fila" },
  SENT: { tone: "ok", label: "Enviada" },
  FAILED: { tone: "danger", label: "Falhou" },
  EXPIRED: { tone: "neutral", label: "Não saiu" },
};

type Store = { id: string; name: string };

function ContactFields({ contact, stores }: { contact?: ContactRow; stores: Store[] }) {
  const allStores = !contact || contact.store_ids.length === 0;
  return <>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="label">Nome<input className="field" name="name" defaultValue={contact?.name} placeholder="Ex.: Ana (proprietária)" maxLength={120} required/></label>
      <label className="label">WhatsApp<input className="field" name="phone" defaultValue={contact ? formatPhone(contact.phone) : undefined} placeholder="(11) 98765-4321" inputMode="tel" required/><span className="field-hint">Com DDD. Outro país: comece com + e o código.</span></label>
    </div>
    <fieldset className="grid gap-2">
      <legend className="panel-title">Avisos</legend>
      {noticeOptions.map((option) => <label key={option.kind} className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="events" value={option.kind} defaultChecked={contact ? contact.events.includes(option.kind) : option.kind !== "SALE"} className="mt-1"/>
        <span><b>{option.label}</b><span className="block text-gray-500">{option.description}</span></span>
      </label>)}
    </fieldset>
    {stores.length > 1 && <fieldset className="grid gap-2">
      <legend className="panel-title">Lojas</legend>
      <p className="text-sm text-gray-500">Marque todas para receber também das lojas que abrir depois.</p>
      {stores.map((store) => <label key={store.id} className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="storeIds" value={store.id} defaultChecked={allStores || contact!.store_ids.includes(store.id)}/>{store.name}
      </label>)}
    </fieldset>}
  </>;
}

/* Avisos do lojista pelo WhatsApp da plataforma: quem recebe, de quais lojas e quais avisos. */
export default async function WhatsappNoticesPage() {
  await requireUser("ADMIN");
  const [contacts, messages, stores, connection, failed] = await Promise.all([
    listContacts(),
    recentMessages(),
    pool.query<Store>("SELECT id,name FROM stores WHERE active ORDER BY name").then((result) => result.rows),
    platformConnection(),
    resendableCount(),
  ]);
  const storeName = new Map(stores.map((store) => [store.id, store.name]));

  return <div className="section-gap">
    <PageHeader
      eyebrow="Configurações"
      title="Avisos no WhatsApp"
      description="Receba no WhatsApp as vendas, o resumo do dia, as contas a pagar, o estoque baixo ou zerado e as notas novas. Cadastre um ou mais números e escolha o que cada um recebe."
      actions={<Modal trigger={<><Plus size={16}/>Novo contato</>} triggerClassName="btn btn-primary" size="md" title="Novo contato" description="O número recebe uma mensagem de confirmação assim que for cadastrado.">
        <ActionForm action={createContactAction} submitLabel="Cadastrar contato" className="grid gap-4"><ContactFields stores={stores}/></ActionForm>
      </Modal>}
    />

    {connection !== "open" && connection !== "disabled" && <p className="notice-error">O WhatsApp que envia os avisos está desconectado no momento. As mensagens ficam guardadas e saem quando ele voltar (por até 24 horas). Se demorar, avise o suporte do Coliseon.</p>}
    {connection === "disabled" && <p className="notice-error">Os avisos pelo WhatsApp ainda não estão ligados neste sistema. Você já pode cadastrar os contatos.</p>}

    {contacts.some((contact) => contact.active) && <section className="card">
      <div className="panel-head"><div>
        <h2 className="panel-title flex items-center gap-2"><Zap size={17}/>Enviar agora</h2>
        <p className="panel-desc">Manda na hora, sem esperar o horário, para os contatos que recebem esse aviso. Cada mensagem traz o link para a tela do sistema.</p>
      </div></div>
      <div className="panel-body flex flex-wrap gap-2">
        <ActionForm action={sendPayablesNowAction} submitLabel="Contas a pagar (hoje e atrasadas)" submitVariant="ghost" inline><span/></ActionForm>
        <ActionForm action={sendSalesNowAction} submitLabel="Vendas de hoje até agora" submitVariant="ghost" inline><span/></ActionForm>
      </div>
    </section>}

    <section className="grid grid-cols-1 gap-4">
      {contacts.map((contact) => {
        const last = contact.last_status ? statusBadge[contact.last_status] : null;
        return <article className="card" key={contact.id}>
          <div className="panel-head">
            <div>
              <h3 className="panel-title flex items-center gap-2"><MessageCircle size={17}/>{contact.name}</h3>
              <p className="panel-desc">{formatPhone(contact.phone)} · {contact.store_ids.length ? contact.store_ids.map((id) => storeName.get(id) ?? "Loja removida").join(", ") : "Todas as lojas"}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {!contact.active && <Badge tone="neutral">Pausado</Badge>}
              {last && <span title={contact.last_error ?? undefined}><Badge tone={last.tone} dot>Última: {last.label}</Badge></span>}
            </div>
          </div>
          <div className="panel-body grid gap-3">
            <div className="flex flex-wrap gap-1">{contact.events.length
              ? contact.events.map((kind) => <Badge key={kind} tone="info">{noticeLabel(kind)}</Badge>)
              : <span className="text-sm text-gray-500">Nenhum aviso escolhido.</span>}</div>
            {contact.last_status === "FAILED" && contact.last_error && <small className="text-red-700">{contact.last_error}</small>}
            <div className="flex flex-wrap gap-2">
              <Modal trigger={<><Pencil size={15}/>Editar</>} size="md" title={`Editar ${contact.name}`} description="Trocar o número envia a confirmação para o número novo.">
                <ActionForm action={updateContactAction} submitLabel="Salvar" className="grid gap-4"><input type="hidden" name="id" value={contact.id}/><ContactFields contact={contact} stores={stores}/></ActionForm>
              </Modal>
              {contact.active && <ActionForm action={testContactAction} submitLabel="Enviar teste" submitVariant="ghost" inline><input type="hidden" name="id" value={contact.id}/></ActionForm>}
              <ActionForm action={toggleContactAction} submitLabel={contact.active ? "Pausar avisos" : "Religar avisos"} submitVariant="ghost" inline>
                <input type="hidden" name="id" value={contact.id}/><input type="hidden" name="active" value={contact.active ? "false" : "true"}/>
              </ActionForm>
              <Modal trigger={<><Trash2 size={15}/>Excluir</>} size="sm" title={`Excluir ${contact.name}?`} description="O número deixa de receber os avisos. As mensagens ainda na fila não saem.">
                <ActionForm action={deleteContactAction} submitLabel="Excluir contato" submitVariant="danger"><input type="hidden" name="id" value={contact.id}/></ActionForm>
              </Modal>
            </div>
          </div>
        </article>;
      })}
      {!contacts.length && <div className="card"><EmptyState icon={BellRing} title="Nenhum contato ainda" description="Cadastre o seu WhatsApp (e o de quem mais precisar) e escolha os avisos."/></div>}
    </section>

    <section className="card">
      <div className="panel-head"><div><h2 className="panel-title flex items-center gap-2"><Send size={17}/>Últimas mensagens</h2><p className="panel-desc">As 30 mais recentes. Contas a pagar saem às 8h e o resumo do dia às 21h.</p></div>
        {failed > 0 && <ActionForm action={resendFailedAction} submitLabel={`Reenviar as ${failed} que falharam`} submitVariant="ghost" inline><span/></ActionForm>}
      </div>
      {messages.length ? <div className="table-wrap"><table>
        <thead><tr><th>Quando</th><th>Para</th><th>Aviso</th><th>Loja</th><th>Situação</th><th className="col-actions"><span className="sr-only">Ações</span></th></tr></thead>
        <tbody>{messages.map((message) => {
          const badge = statusBadge[message.status] ?? { tone: "neutral" as Tone, label: message.status };
          return <tr key={message.id}>
            <td><DateTimeCell value={message.created_at}/></td>
            <td>{message.contact_name ?? formatPhone(message.phone)}</td>
            <td>{noticeLabel(message.kind)}</td>
            <td>{message.store_name ?? "—"}</td>
            <td><Badge tone={badge.tone} dot>{badge.label}</Badge>{message.error && message.status !== "SENT" && <small className="block text-red-700">{message.error}</small>}</td>
            <td className="col-actions">{message.status !== "SENT" && message.contact_name && <ActionForm action={resendMessageAction} submitLabel={message.status === "PENDING" ? "Tentar agora" : "Reenviar"} submitVariant="ghost" inline><input type="hidden" name="id" value={message.id}/></ActionForm>}</td>
          </tr>;
        })}</tbody>
      </table></div> : <EmptyState icon={Send} title="Nenhuma mensagem ainda" description="Assim que um contato for cadastrado, a confirmação aparece aqui."/>}
    </section>
  </div>;
}
