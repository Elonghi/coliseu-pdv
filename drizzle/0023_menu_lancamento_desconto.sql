CREATE TABLE "store_menu_settings" (
	"store_id" uuid PRIMARY KEY DEFAULT app_current_store() NOT NULL,
	"hidden_items" text[] DEFAULT '{}'::text[] NOT NULL,
	"updated_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fiscal_invoices" ADD COLUMN "payable_status" varchar(10) DEFAULT 'NONE' NOT NULL;--> statement-breakpoint
ALTER TABLE "fiscal_invoices" ADD COLUMN "payable_decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fiscal_invoices" ADD COLUMN "payable_decided_by_id" uuid;--> statement-breakpoint
ALTER TABLE "fiscal_invoices" ADD COLUMN "payable_decision_note" text;--> statement-breakpoint
ALTER TABLE "sale_items" ADD COLUMN "discount_forced" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "store_menu_settings" ADD CONSTRAINT "store_menu_settings_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_menu_settings" ADD CONSTRAINT "store_menu_settings_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fiscal_invoices" ADD CONSTRAINT "fiscal_invoices_payable_decided_by_id_users_id_fk" FOREIGN KEY ("payable_decided_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "fiscal_invoices_payable_status_idx" ON "fiscal_invoices" USING btree ("payable_status");--> statement-breakpoint
ALTER TABLE "fiscal_invoices" ADD CONSTRAINT "fiscal_invoices_payable_status_valid" CHECK ("fiscal_invoices"."payable_status" IN ('NONE', 'PENDING', 'LAUNCHED', 'DISMISSED'));--> statement-breakpoint
-- ===================================================================================================================
-- Menu por loja, confirmação do lançamento da nota e desconto forçado.
-- ===================================================================================================================

-- 1) Menu lateral por loja: trava de isolamento (mesmo padrão das demais tabelas de loja).
ALTER TABLE "store_menu_settings" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "store_menu_settings" USING ("store_id" = ANY(app_scope_stores())) WITH CHECK ("store_id" = ANY(app_scope_stores()));--> statement-breakpoint

-- 2) Notas que já estão no contas a pagar ficam como lançadas. As demais não têm nada a lançar: até aqui as duplicatas entravam sozinhas na importação.
UPDATE "fiscal_invoices" f SET "payable_status" = 'LAUNCHED', "payable_decided_at" = a."created_at", "payable_decided_by_id" = a."created_by_id"
  FROM "financial_accounts" a WHERE a."fiscal_invoice_id" = f."id";
