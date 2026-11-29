CREATE TABLE "workout_session_changes" (
	"session_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"exercise_id" uuid NOT NULL,
	"swap_exercise_id" uuid,
	"moved_at" timestamp with time zone,
	CONSTRAINT "workout_session_changes_session_id_exercise_id_pk" PRIMARY KEY("session_id","exercise_id")
);
--> statement-breakpoint
ALTER TABLE "workout_session_changes" ADD CONSTRAINT "workout_session_changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_session_changes" ADD CONSTRAINT "workout_session_changes_exercise_id_exercises_id_fk" FOREIGN KEY ("exercise_id") REFERENCES "public"."exercises"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_session_changes" ADD CONSTRAINT "workout_session_changes_swap_exercise_id_exercises_id_fk" FOREIGN KEY ("swap_exercise_id") REFERENCES "public"."exercises"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workout_session_changes" ADD CONSTRAINT "workout_session_changes_session_owner_fk" FOREIGN KEY ("session_id","user_id") REFERENCES "public"."workout_sessions"("id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "workout_session_changes" TO life_tracker_app;--> statement-breakpoint
UPDATE "exercises" SET "name" = 'Seated hamstring curl' WHERE "user_id" IS NULL AND "name" = 'Seated/lying hamstring curl';--> statement-breakpoint
UPDATE "exercises" SET "name" = 'Barbell squat' WHERE "user_id" IS NULL AND "name" = 'Barbell squat / Leg press';
