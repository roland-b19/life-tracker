import { requirePageUser } from "@/server/auth";
import { getClaudeConnection } from "@/lib/claude-connection";
import { listSessions } from "@/server/sessions";
import { isClaudeEnabled } from "@/lib/features";
import { SettingsClient } from "./settings-client";

export default async function SettingsPage() {
  const user = await requirePageUser("/settings");

  // Settings is always shown (Appearance); only the Claude card and its data sit behind the flag.
  const connection = isClaudeEnabled() ? await getClaudeConnection(user.id) : null;

  const devices = (await listSessions(user.id)).map((d) => ({
    ...d,
    createdAt: d.createdAt.toISOString(),
    lastSeenAt: d.lastSeenAt.toISOString(),
  }));

  return (
    <SettingsClient
      userName={user.name}
      initialConnectedAt={connection?.connectedAt.toISOString() ?? null}
      devices={devices}
      currentDeviceId={user.sid}
    />
  );
}
