CREATE TABLE "todo_completions" (
	"todo_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "todo_completions_todo_id_day_pk" PRIMARY KEY("todo_id","day")
);
--> statement-breakpoint
ALTER TABLE "shopping_items" ADD COLUMN "is_history" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "todos" ADD COLUMN "original_due_date" date;--> statement-breakpoint
ALTER TABLE "workout_sets" ADD COLUMN "plate_kg" numeric(6, 2);--> statement-breakpoint
ALTER TABLE "todo_completions" ADD CONSTRAINT "todo_completions_todo_id_todos_id_fk" FOREIGN KEY ("todo_id") REFERENCES "public"."todos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "todo_completions" ADD CONSTRAINT "todo_completions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "todo_completions_user_idx" ON "todo_completions" USING btree ("user_id");--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "todo_completions" TO life_tracker_app;--> statement-breakpoint
INSERT INTO "todo_completions" ("todo_id", "user_id", "day", "completed_at")
SELECT "id", "user_id", ("completed_at" AT TIME ZONE 'Europe/Bucharest')::date, "completed_at"
FROM "todos"
WHERE "is_completed" AND "completed_at" IS NOT NULL;--> statement-breakpoint
UPDATE "shopping_items" SET "is_history" = true WHERE "cleared_at" IS NOT NULL AND "is_bought";--> statement-breakpoint
UPDATE "workout_sets" AS s SET "plate_kg" = w."kg"
FROM "exercise_plate_weights" AS w
WHERE s."load_type" = 'plates' AND w."user_id" = s."user_id" AND w."exercise_id" = s."exercise_id";--> statement-breakpoint
DELETE FROM "push_subscriptions" AS p
USING "push_subscriptions" AS newer
WHERE p."endpoint" = newer."endpoint"
  AND (newer."created_at", newer."id") > (p."created_at", p."id");--> statement-breakpoint
CREATE UNIQUE INDEX "push_subscriptions_endpoint_uniq" ON "push_subscriptions" USING btree ("endpoint");