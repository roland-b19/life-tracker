"use client";

import { useRef } from "react";
import { Badge, Card, SmallButton } from "../components/blocks";
import { DeleteButton, ListBox } from "../components/lists";
import { undoWith, useToast } from "../components/toast";
import { useOnce } from "../components/once";
import { useServerState } from "../components/server-state";
import { restoreDevicesAction, signOutDevicesAction } from "@/actions/sessions";
import { UNKNOWN_DEVICE } from "@/lib/device-label";
import { appDay, formatDMY } from "@/lib/format-date";

export interface Device {
  id: string;
  device: string | null;
  createdAt: string;
  lastSeenAt: string;
}

/** What a Devices toast touches (D-040): the user's session rows. */
const touches = ["user_sessions:*"];

const name = (d: Device) => d.device ?? UNKNOWN_DEVICE;
const day = (iso: string) => formatDMY(appDay(new Date(iso)));
const newestUseFirst = (a: Device, b: Device) => b.lastSeenAt.localeCompare(a.lastSeenAt);

/** The user's signed-in devices (D-088): a sign-out per other device, and one for all of them, each with Undo. */
export function DevicesCard({ initialDevices, currentId }: { initialDevices: Device[]; currentId: string }) {
  const [devices, setDevices] = useServerState(initialDevices);
  const { showToast } = useToast();
  const once = useOnce();
  const tappedButton = useRef<Element | null>(null);
  const others = devices.filter((d) => d.id !== currentId);

  // Puts the deleted rows back on screen first, and takes them off again when the server refuses or does not answer.
  const undo = (ended: Device[]) =>
    undoWith(
      showToast,
      async () => {
        setDevices((now) => [...now.filter((d) => !ended.some((e) => e.id === d.id)), ...ended].sort(newestUseFirst));
        const back = await restoreDevicesAction({ rows: ended }).catch(() => null);
        if (!back?.success) setDevices((now) => now.filter((d) => !ended.some((e) => e.id === d.id)));
        return back;
      },
      (back) => (back && !back.success ? back.error : "Failed to undo"),
    );

  async function signOut(ids: string[]) {
    const before = devices;
    setDevices((now) => now.filter((d) => !ids.includes(d.id)));
    const answer = await signOutDevicesAction({ ids }).catch(() => null);
    if (!answer?.success) {
      setDevices(before);
      return showToast({ message: answer?.error ?? "Failed to sign out", type: "warning" });
    }
    // Nothing deleted: the devices were already gone, and the screen shows it.
    if (answer.ended.length === 0) return;
    showToast({
      message: answer.ended.length === 1 ? `Signed out ${name(answer.ended[0])}` : `Signed out ${answer.ended.length} devices`,
      type: "success",
      touches,
      onUndo: undo(answer.ended),
    });
  }

  return (
    <Card
      id="devices-title"
      title="Devices"
      end={
        // Always rendered, so the header keeps its shape when there is no other device.
        <SmallButton
          onClick={(e) => once("all", () => signOut(others.map((d) => d.id)), e.currentTarget)}
          style={others.length ? undefined : { visibility: "hidden" }}
          aria-hidden={others.length ? undefined : true}
          tabIndex={others.length ? undefined : -1}
        >
          Sign out everywhere else
        </SmallButton>
      }
    >
      <ListBox className="entries">
        {devices.map((d) => (
          <div key={d.id} className="entry-row item-row" onClickCapture={(e) => (tappedButton.current = (e.target as Element).closest("button"))}>
            <strong className="item-name">
              {name(d)} {d.id === currentId && <Badge kind="info">This device</Badge>}
            </strong>
            <div className="item-meta">
              <span className="muted number-tabular">
                Signed in {day(d.createdAt)} · Last used {day(d.lastSeenAt)}
              </span>
            </div>
            {d.id !== currentId && (
              <div className="item-actions">
                <DeleteButton label={`Sign out ${name(d)}`} title="Sign out" onClick={() => once(d.id, () => signOut([d.id]), tappedButton.current)} />
              </div>
            )}
          </div>
        ))}
      </ListBox>
    </Card>
  );
}
