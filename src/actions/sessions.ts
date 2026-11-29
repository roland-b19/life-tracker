"use server";

import { z } from "zod";
import { requireSession } from "@/server/auth";
import { endSessions, restoreSessions } from "@/server/sessions";
import { Refusal, respond } from "@/lib/validations/result";
import { uuid } from "@/lib/validations/common";

const MAX_DEVICES = 100;

const signOutSchema = z.object({ ids: z.array(uuid).min(1).max(MAX_DEVICES) });

const restoreSchema = z.object({
  rows: z
    .array(
      z.object({
        id: uuid,
        device: z.string().max(80).nullable(),
        createdAt: z.string().datetime(),
        lastSeenAt: z.string().datetime(),
      }),
    )
    .min(1)
    .max(MAX_DEVICES),
});

/** Signs these devices out: their sessions are deleted at once. Never this device's own (the menu's Sign out ends it). */
export async function signOutDevicesAction(rawInput: unknown) {
  return respond(async () => {
    const { userId, sid } = await requireSession();
    const { ids } = signOutSchema.parse(rawInput);
    if (ids.includes(sid)) throw new Refusal("Use Sign out in the menu to leave this device.");
    const ended = await endSessions(userId, ids);
    // Undo needs exactly what was deleted: only the rows that were this user's.
    return { ended: ended.map((r) => ({ ...r, createdAt: r.createdAt.toISOString(), lastSeenAt: r.lastSeenAt.toISOString() })) };
  });
}

/** Undo of a sign-out: puts the deleted sessions back under their old ids, for this user only, as they were. */
export async function restoreDevicesAction(rawInput: unknown) {
  return respond(async () => {
    const { userId } = await requireSession();
    const { rows } = restoreSchema.parse(rawInput);
    const back = await restoreSessions(
      userId,
      rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt), lastSeenAt: new Date(r.lastSeenAt) })),
    );
    if (!back) throw new Refusal("These devices could not be signed back in.");
    return { restored: rows.length };
  });
}
