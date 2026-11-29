"use server";
import{revalidatePath}from"next/cache";import type{ActionState}from"@/modules/admin/actions";import{pool}from"@/db";import{ensureInternalBarcode}from"@/lib/barcode";import{permissions}from"@/modules/auth/permissions";import{requirePermission}from"@/modules/auth/session";import{checkNewBarcode,setProductBarcode}from"@/modules/catalog/service";
export async function generateBarcodeAction(_:ActionState,form:FormData):Promise<ActionState>{try{const user=await requirePermission(permissions.CATALOG_MANAGE),id=String(form.get("productId")??"");const barcode=await ensureInternalBarcode(id);await pool.query("INSERT INTO audit_logs(user_id,action,entity_type,entity_id,after) VALUES ($1,'BARCODE_GENERATE','product',$2,$3)",[user.id,id,JSON.stringify({barcode})]);revalidatePath("/admin/labels");revalidatePath("/admin/products");return{ok:`Código ${barcode} gerado.`}}catch(error){return{error:error instanceof Error?error.message:"Não foi possível gerar o código."}}}

export type BarcodeLinkResult = { ok: string; barcode: string } | { error: string };

/* Modal "Vincular código de barras". Produto já cadastrado: grava na hora. Produto novo: só confere, e o código vai junto no "Criar produto".
 * `barcode` vazio desvincula. */
export async function linkBarcodeAction(input: { productId: string | null; barcode: string }): Promise<BarcodeLinkResult> {
  try {
    const user = await requirePermission(permissions.CATALOG_MANAGE);
    const productId = input.productId ? String(input.productId) : null;
    const raw = String(input.barcode ?? "");
    if (!productId) {
      const barcode = raw.trim() ? await checkNewBarcode(raw) : "";
      return { barcode, ok: barcode ? `Código ${barcode} será vinculado ao criar o produto.` : "Código removido." };
    }
    const saved = await setProductBarcode(productId, raw, user.id);
    revalidatePath("/admin/products"); revalidatePath(`/admin/products/${productId}`); revalidatePath("/admin/labels");
    return { barcode: saved.barcode ?? "", ok: saved.barcode ? `Código ${saved.barcode} vinculado a ${saved.name}.` : `Código de barras removido de ${saved.name}.` };
  } catch (error) {
    if ((error as { digest?: string })?.digest?.startsWith("NEXT_REDIRECT")) throw error; // sessão expirada: vai para o login
    return { error: error instanceof Error ? error.message : "Não foi possível vincular o código." };
  }
}
