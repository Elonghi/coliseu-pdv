import { Store } from "lucide-react";
import { ActionForm } from "@/components/action-form";
import { adminNavigationGroups, lockedHrefs } from "@/components/admin-navigation";
import { EmptyState, PageHeader } from "@/components/ui";
import { requireUser } from "@/modules/auth/session";
import { resetMenuAction, saveMenuAction } from "@/modules/menu/actions";
import { loadHiddenMenuItems } from "@/modules/menu/service";

export const dynamic = "force-dynamic";

export default async function MenuSettingsPage() {
  const user = await requireUser("ADMIN");
  const header = <PageHeader eyebrow="Configurações" title="Menu lateral" description="Escolha o que aparece no menu lateral da loja. Desmarque o que a sua equipe não usa para deixar o menu mais limpo."/>;
  if (user.consolidated) {
    return <div className="section-gap">{header}<EmptyState icon={Store} title="Escolha uma loja" description="O menu é de cada loja. Escolha a loja no seletor do menu para configurar o dela."/></div>;
  }
  const hidden = new Set(await loadHiddenMenuItems(user.activeStoreId));

  return <div className="section-gap">
    {header}
    <section className="card p-5 grid gap-5">
      <ActionForm action={saveMenuAction} submitLabel="Salvar menu" className="grid gap-5">
        {adminNavigationGroups.map((group) => <fieldset key={group.id} className="grid gap-2">
          <legend className="chip-label mb-1">{group.label}</legend>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {group.links.map(([href, label, Icon]) => {
              const locked = lockedHrefs.has(href);
              return <label className="check-card" key={href}>
                <input type="checkbox" name="visible" value={href} defaultChecked={locked || !hidden.has(href)} disabled={locked}/>
                {/* Um campo desabilitado não vai no formulário: o atalho fixo nunca entra na lista de escondidos de qualquer jeito. */}
                <Icon size={16}/><span>{label}</span>{locked && <small className="muted ml-auto">sempre visível</small>}
              </label>;
            })}
          </div>
        </fieldset>)}
        <p className="field-hint">Esconder um atalho não bloqueia a tela: quem tem a permissão ainda abre o endereço direto. Para impedir o acesso, use as permissões em Usuários. A mudança vale para todos os usuários desta loja e fica registrada na auditoria.</p>
      </ActionForm>
    </section>
    <section className="card p-5 grid gap-3">
      <h2 className="panel-title">Voltar ao padrão</h2>
      <p className="panel-desc">Mostra de novo todos os atalhos do menu desta loja.</p>
      <ActionForm action={resetMenuAction} submitLabel="Restaurar menu completo" submitVariant="ghost" className="grid gap-2"><span className="sr-only">Restaurar o menu completo</span></ActionForm>
    </section>
  </div>;
}
