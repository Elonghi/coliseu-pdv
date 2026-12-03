ALTER TYPE "public"."stock_movement_type" ADD VALUE 'PRIZE';--> statement-breakpoint
CREATE TABLE "prize_award_items" (
	"store_id" uuid DEFAULT app_current_store() NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"award_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"product_name" varchar(180) NOT NULL,
	"quantity" integer NOT NULL,
	"unit_cost_cents" integer NOT NULL,
	CONSTRAINT "prize_award_items_quantity_valid" CHECK ("prize_award_items"."quantity" BETWEEN 1 AND 9999),
	CONSTRAINT "prize_award_items_cost_valid" CHECK ("prize_award_items"."unit_cost_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "prize_awards" (
	"store_id" uuid DEFAULT app_current_store() NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reason" varchar(160) NOT NULL,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "prize_award_id" uuid;--> statement-breakpoint
ALTER TABLE "prize_award_items" ADD CONSTRAINT "prize_award_items_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prize_award_items" ADD CONSTRAINT "prize_award_items_award_id_prize_awards_id_fk" FOREIGN KEY ("award_id") REFERENCES "public"."prize_awards"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prize_award_items" ADD CONSTRAINT "prize_award_items_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prize_awards" ADD CONSTRAINT "prize_awards_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prize_awards" ADD CONSTRAINT "prize_awards_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prize_award_items_award_idx" ON "prize_award_items" USING btree ("award_id");--> statement-breakpoint
CREATE INDEX "prize_award_items_product_idx" ON "prize_award_items" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "prize_awards_store_created_idx" ON "prize_awards" USING btree ("store_id","created_at");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_prize_award_id_prize_awards_id_fk" FOREIGN KEY ("prize_award_id") REFERENCES "public"."prize_awards"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_movements_prize_award_idx" ON "stock_movements" USING btree ("prize_award_id");--> statement-breakpoint
-- ===================================================================================================================
-- Premiações: travas por loja e consistência entre tabelas (mesmo padrão das demais tabelas de loja).
-- ===================================================================================================================

-- 1) Travas (RLS): cada linha só é visível e gravável dentro do escopo da loja da requisição.
DO $rls$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['prize_awards', 'prize_award_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY "tenant_isolation" ON %I USING ("store_id" = ANY(app_scope_stores())) WITH CHECK ("store_id" = ANY(app_scope_stores()))', t);
  END LOOP;
END $rls$;--> statement-breakpoint

-- 2) Cada linha ligada a outra precisa ser da mesma loja (o produto pode ser compartilhado entre as lojas do lojista).
CREATE TRIGGER "prize_award_items_award_id_same_store" BEFORE INSERT OR UPDATE OF "store_id","award_id" ON "prize_award_items" FOR EACH ROW EXECUTE FUNCTION "enforce_same_store"('prize_awards','award_id');--> statement-breakpoint
CREATE TRIGGER "prize_award_items_product_id_same_store" BEFORE INSERT OR UPDATE OF "store_id","product_id" ON "prize_award_items" FOR EACH ROW EXECUTE FUNCTION "enforce_same_store"('products','product_id');--> statement-breakpoint
CREATE TRIGGER "stock_movements_prize_award_id_same_store" BEFORE INSERT OR UPDATE OF "store_id","prize_award_id" ON "stock_movements" FOR EACH ROW EXECUTE FUNCTION "enforce_same_store"('prize_awards','prize_award_id');
