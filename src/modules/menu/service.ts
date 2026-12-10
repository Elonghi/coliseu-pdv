import { pool } from "@/db";
import { adminNavigationGroups, lockedHrefs } from "@/components/admin-navigation";
import { requireActiveStore } from "@/modules/stores/context";

/* Menu lateral por loja: o administrador escolhe quais atalhos aparecem. Esconder um atalho não tira o acesso à tela
 * (isso é das permissões de cada usuário); só deixa o menu mais limpo para a equipe daquela loja. */

/** Endereços que o administrador pode esconder: todos, menos os que nunca saem do menu. */
export const configurableHrefs: ReadonlySet<string> = new Set(
  adminNavigationGroups.flatMap((group) => group.links.map((link) => link[0] as string)).filter((href) => !lockedHrefs.has(href)),
);

export async function loadHiddenMenuItems(storeId: string | null): Promise<string[]> {
  if (!storeId) return [];
  const result = await pool.query<{ hidden_items: string[] }>("SELECT hidden_items FROM store_menu_settings WHERE store_id=$1", [storeId]);
  // Endereços que saíram do sistema depois de salvos são ignorados.
  return (result.rows[0]?.hidden_items ?? []).filter((href) => configurableHrefs.has(href));
}

/** Guarda os atalhos escondidos na loja ativa e registra a mudança na auditoria. Devolve quantos ficaram escondidos. */
export async function saveHiddenMenuItems(hidden: string[], userId: string): Promise<number> {
  const clean = [...new Set(hidden)].filter((href) => configurableHrefs.has(href)).sort();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const storeId = await requireActiveStore(client, "escolher o menu");
    const before = (await client.query<{ hidden_items: string[] }>("SELECT hidden_items FROM store_menu_settings WHERE store_id=$1", [storeId])).rows[0]?.hidden_items ?? [];
    await client.query(`INSERT INTO store_menu_settings (store_id,hidden_items,updated_by_id) VALUES ($1,$2::text[],$3)
      ON CONFLICT (store_id) DO UPDATE SET hidden_items=EXCLUDED.hidden_items,updated_by_id=EXCLUDED.updated_by_id,updated_at=now()`, [storeId, clean, userId]);
    await client.query("INSERT INTO audit_logs (user_id,action,entity_type,entity_id,before,after) VALUES ($1,'MENU_SETTINGS_UPDATE','store',$2,$3,$4)", [userId, storeId, JSON.stringify({ hidden: before }), JSON.stringify({ hidden: clean })]);
    await client.query("COMMIT");
    return clean.length;
  } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
}
