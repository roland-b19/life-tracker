CREATE TABLE "todo_day_stats" (
	"user_id" uuid NOT NULL,
	"space" varchar(20) NOT NULL,
	"day" date NOT NULL,
	"done" integer NOT NULL,
	"total" integer NOT NULL,
	CONSTRAINT "todo_day_stats_user_id_space_day_pk" PRIMARY KEY("user_id","space","day"),
	CONSTRAINT "todo_day_stats_done_total" CHECK ("todo_day_stats"."done" >= 0 AND "todo_day_stats"."total" >= "todo_day_stats"."done")
);
--> statement-breakpoint
ALTER TABLE "todos" ADD COLUMN "deleted_on" date;--> statement-breakpoint
ALTER TABLE "todo_day_stats" ADD CONSTRAINT "todo_day_stats_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON TABLE "todo_day_stats" TO life_tracker_app;
