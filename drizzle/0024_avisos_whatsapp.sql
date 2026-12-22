CREATE TABLE "notification_events" (
	"store_id" uuid DEFAULT app_current_store() NOT NULL,
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "notification_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"kind" varchar(30) NOT NULL,
	"ref_id" varchar(64) NOT NULL,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "notification_events_kind_valid" CHECK ("notification_events"."kind" IN ('SALE','LOW_STOCK','OUT_OF_STOCK','NEW_INVOICE'))
);
--> statement-breakpoint
CREATE TABLE "notification_job_runs" (
	"job" varchar(30) NOT NULL,
	"run_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_job_runs_job_run_date_pk" PRIMARY KEY("job","run_date")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_contacts" (
	"account_id" uuid DEFAULT app_current_account() NOT NULL,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(120) NOT NULL,
	"phone" varchar(20) NOT NULL,
	"store_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"events" text[] DEFAULT '{}'::text[] NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_contacts_phone_valid" CHECK ("whatsapp_contacts"."phone" ~ '^[0-9]{10,15}$'),
	CONSTRAINT "whatsapp_contacts_events_valid" CHECK ("whatsapp_contacts"."events" <@ ARRAY['SALE','DAILY_SUMMARY','PAYABLES_DUE','LOW_STOCK','OUT_OF_STOCK','NEW_INVOICE']::text[])
);
--> statement-breakpoint
CREATE TABLE "whatsapp_messages" (
	"account_id" uuid DEFAULT app_current_account() NOT NULL,
	"store_id" uuid,
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid,
	"phone" varchar(20) NOT NULL,
	"kind" varchar(30) NOT NULL,
	"body" text NOT NULL,
	"status" varchar(10) DEFAULT 'PENDING' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"dedupe_key" varchar(200),
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	CONSTRAINT "whatsapp_messages_status_valid" CHECK ("whatsapp_messages"."status" IN ('PENDING','SENT','FAILED','EXPIRED')),
	CONSTRAINT "whatsapp_messages_kind_valid" CHECK ("whatsapp_messages"."kind" IN ('SALE','DAILY_SUMMARY','PAYABLES_DUE','LOW_STOCK','OUT_OF_STOCK','NEW_INVOICE','CONFIRMATION','TEST'))
);
--> statement-breakpoint
ALTER TABLE "notification_events" ADD CONSTRAINT "notification_events_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_contacts" ADD CONSTRAINT "whatsapp_contacts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_contacts" ADD CONSTRAINT "whatsapp_contacts_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_store_id_stores_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."stores"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ADD CONSTRAINT "whatsapp_messages_contact_id_whatsapp_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."whatsapp_contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_events_store_idx" ON "notification_events" USING btree ("store_id");--> statement-breakpoint
CREATE INDEX "notification_events_pending_idx" ON "notification_events" USING btree ("id") WHERE "notification_events"."processed_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_contacts_account_phone_uidx" ON "whatsapp_contacts" USING btree ("account_id","phone");--> statement-breakpoint
CREATE INDEX "whatsapp_contacts_account_idx" ON "whatsapp_contacts" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_messages_dedupe_uidx" ON "whatsapp_messages" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "whatsapp_messages_queue_idx" ON "whatsapp_messages" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "whatsapp_messages_account_idx" ON "whatsapp_messages" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "whatsapp_messages_contact_idx" ON "whatsapp_messages" USING btree ("contact_id");--> statement-breakpoint
-- Isolamento: contatos e mensagens são do lojista (o painel do sistema só lê, para acompanhar a fila); os fatos são da loja.
-- notification_job_runs é só do worker (global, sem dados de lojista).
ALTER TABLE "whatsapp_contacts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "whatsapp_contacts" USING (app_scope_platform() OR "account_id" = app_scope_account()) WITH CHECK ("account_id" = app_scope_account());--> statement-breakpoint
ALTER TABLE "whatsapp_messages" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "whatsapp_messages" USING (app_scope_platform() OR "account_id" = app_scope_account()) WITH CHECK ("account_id" = app_scope_account());--> statement-breakpoint
ALTER TABLE "notification_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "notification_events" USING ("store_id" = ANY(app_scope_stores())) WITH CHECK ("store_id" = ANY(app_scope_stores()));--> statement-breakpoint
-- Venda nova vira fato para o worker de avisos, na mesma transação. Se gravar o fato falhar, a venda segue (só um aviso no log).
CREATE FUNCTION "notify_sale_created"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    INSERT INTO "notification_events" ("store_id","kind","ref_id") VALUES (NEW."store_id",'SALE',NEW."id"::text);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Aviso de venda não registrado (venda %): %', NEW."id", SQLERRM;
  END;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "sales_notify_created" AFTER INSERT ON "sales" FOR EACH ROW EXECUTE FUNCTION "notify_sale_created"();--> statement-breakpoint
-- Estoque que cai: zerou (de algo para 0) ou ficou baixo (passou do mínimo do produto para baixo, sem zerar). Só na queda e só
-- ao cruzar o limite, então cada produto avisa uma vez até o saldo voltar a subir. Toda gravação de saldo passa por
-- product_stock (src/modules/stock/ledger.ts), então venda, comanda, inventário, premiação e nota caem aqui.
CREATE FUNCTION "notify_stock_level"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  minimum integer;
BEGIN
  IF NEW."quantity" >= OLD."quantity" THEN RETURN NULL; END IF;
  BEGIN
    SELECT p."minimum_stock" INTO minimum FROM "products" p WHERE p."id" = NEW."product_id" AND p."active";
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF NEW."quantity" = 0 THEN
      INSERT INTO "notification_events" ("store_id","kind","ref_id","payload")
      VALUES (NEW."store_id",'OUT_OF_STOCK',NEW."product_id"::text,jsonb_build_object('quantity',0,'minimum',minimum));
    ELSIF minimum > 0 AND NEW."quantity" <= minimum AND OLD."quantity" > minimum THEN
      INSERT INTO "notification_events" ("store_id","kind","ref_id","payload")
      VALUES (NEW."store_id",'LOW_STOCK',NEW."product_id"::text,jsonb_build_object('quantity',NEW."quantity",'minimum',minimum));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Aviso de estoque não registrado (produto %): %', NEW."product_id", SQLERRM;
  END;
  RETURN NULL;
END $$;--> statement-breakpoint
CREATE TRIGGER "product_stock_notify_level" AFTER UPDATE OF "quantity" ON "product_stock" FOR EACH ROW EXECUTE FUNCTION "notify_stock_level"();
