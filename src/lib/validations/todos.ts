import { z } from "zod";
import { categorySchema } from "./categories";
import { addDays, toISODate } from "@/lib/format-date";
import { FUTURE_DATE, isoDate, newId, uuid } from "./common";
import { visible } from "@/lib/rules";

const todoSpaceSchema = z.enum(["personal", "business"]);
// "none" for a one-off task, "daily" for a repeating one.
const recurrencePatternSchema = z.enum(["none", "daily"]);

const todoFields = z.object({
  space: todoSpaceSchema.default("personal"),
  // Too long is told with the shared "Too long (max 150)" (validations/result.ts).
  title: z.string().trim().min(1, "Title is required").max(150).refine(visible, "Title is required"),
  isRecurring: z.boolean().default(false),
  recurrencePattern: recurrencePatternSchema.default("none"),
  dueDate: isoDate,
  reminderTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Invalid time format (HH:MM)")
    .optional()
    .nullable(),
  // Only the daily list shows it; every task has one, "other" when it was never filed and always for a one-off task.
  category: categorySchema.default("other"),
});

/** A new task, with the id the add form made when it opened (D-040). */
export const addTodoSchema = todoFields.extend({ id: newId });

// A time the screen sends back (Undo) can be a minute ahead of the server clock, never more: a year-2099 time would pin a task on top for good.
const notInFuture = z.coerce.date().refine((d) => d.getTime() <= Date.now() + 60_000, FUTURE_DATE);

/** The most completion days a delete answers and an Undo takes back. */
export const MAX_COMPLETIONS = 5000;

/** A day a task was ticked (D-052). */
// A tick is stamped on the server's today; one made just before midnight can show tomorrow's day on a clock a bit ahead, never more.
const EARLIEST_TIME = new Date("2000-01-01T00:00:00Z");
const sane = notInFuture.refine((d) => d.getTime() >= EARLIEST_TIME.getTime(), "Date is too far in the past");
const completionSchema = z.object({ day: isoDate.refine((day) => day <= addDays(toISODate(), 1), FUTURE_DATE), completedAt: sane });

/** Undo of a delete: the same row back, with its id and the days it was ticked. */
export const restoreTodoSchema = todoFields
  .extend({
    id: uuid,
    isCompleted: z.boolean(),
    isCarriedOver: z.boolean(),
    completedAt: notInFuture.nullable().optional(), // when the box last changed, so Undo keeps the list order
    createdAt: notInFuture,
    placedAt: notInFuture.optional(), // its place in the list, so Undo keeps the order
    originalDueDate: isoDate.nullable().optional(), // the first due date of a carried-over task
    completions: z.array(completionSchema).max(MAX_COMPLETIONS).optional(), // the days it was ticked
  })
  .refine((t) => !t.originalDueDate || t.originalDueDate <= t.dueDate, { path: ["originalDueDate"], message: "The first due date cannot be after the due date" });

export const toggleTodoSchema = z.object({
  id: uuid,
  isCompleted: z.boolean(),
  day: isoDate, // the day the page shows: a daily task is ticked for today only (D-052)
});

/** An edit sends only the fields it changed (D-040); the others keep what is stored. */
export const updateTodoSchema = z.object({
  id: uuid,
  title: todoFields.shape.title.optional(),
  reminderTime: todoFields.shape.reminderTime,
  // The one-off form has no category; a one-off task keeps "other" whatever is sent.
  category: categorySchema.optional(),
});

export const deleteTodoSchema = z.object({ id: uuid });

// The browsers' push services: Chrome, Edge, Firefox and Safari. The push sender (Azure) calls the saved address, so
// only these hosts, exactly or as a dot-suffix (never "fcm.googleapis.com.attacker.com" or "evilfcm.googleapis.com").
const PUSH_HOSTS = ["fcm.googleapis.com"];
const PUSH_HOST_SUFFIXES = [".notify.windows.com", ".push.services.mozilla.com", ".push.apple.com"];
// Never throws: a refine still runs after the url check fails, and that check reports the malformed address.
const isPushService = (endpoint: string) => {
  if (!URL.canParse(endpoint)) return true;
  const { hostname } = new URL(endpoint);
  return PUSH_HOSTS.includes(hostname) || PUSH_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
};

// Any https address, at most 500 characters. Deleting takes this, so an owner can always remove an older stored row.
export const pushEndpointSchema = z.url({ protocol: /^https$/ }).max(500);

export const pushSubscriptionSchema = z.object({
  // https only, and only a browser's push service: the push sender (Azure) will call this address, so it must not be
  // http, any other scheme or a host of someone else's.
  endpoint: pushEndpointSchema.refine(isPushService, "Reminders are not available in this browser"),
  p256dhKey: z.string().trim().min(1).max(255),
  authKey: z.string().trim().min(1).max(255),
});

export type TodoSpace = z.infer<typeof todoSpaceSchema>;
// Callers that never file a task (tests, the carry-over) can leave the category out: it is then "other".
export type AddTodoInput = Omit<z.infer<typeof todoFields>, "category"> & { category?: string };
export type RestoreTodoInput = z.infer<typeof restoreTodoSchema>;
export type TodoCompletion = z.infer<typeof completionSchema>;
export type ToggleTodoInput = z.infer<typeof toggleTodoSchema>;
export type UpdateTodoInput = z.infer<typeof updateTodoSchema>;
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

