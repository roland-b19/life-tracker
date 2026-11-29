ALTER TABLE "todos" ADD CONSTRAINT "todos_id_user_uniq" UNIQUE("id","user_id");--> statement-breakpoint
ALTER TABLE "workout_sessions" ADD CONSTRAINT "workout_sessions_id_user_uniq" UNIQUE("id","user_id");--> statement-breakpoint
ALTER TABLE "workout_splits" ADD CONSTRAINT "workout_splits_id_user_uniq" UNIQUE("id","user_id");--> statement-breakpoint
ALTER TABLE "todo_completions" DROP CONSTRAINT "todo_completions_todo_id_todos_id_fk";
--> statement-breakpoint
ALTER TABLE "workout_sets" DROP CONSTRAINT "workout_sets_session_id_workout_sessions_id_fk";
--> statement-breakpoint
ALTER TABLE "workout_split_days" DROP CONSTRAINT "workout_split_days_split_id_workout_splits_id_fk";
--> statement-breakpoint
ALTER TABLE "todo_completions" ADD CONSTRAINT "todo_completions_todo_owner_fk" FOREIGN KEY ("todo_id","user_id") REFERENCES "public"."todos"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_sets" ADD CONSTRAINT "workout_sets_session_owner_fk" FOREIGN KEY ("session_id","user_id") REFERENCES "public"."workout_sessions"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_split_days" ADD CONSTRAINT "workout_split_days_split_owner_fk" FOREIGN KEY ("split_id","user_id") REFERENCES "public"."workout_splits"("id","user_id") ON DELETE cascade ON UPDATE no action;
