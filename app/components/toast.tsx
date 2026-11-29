"use client";

import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { CheckIcon, CloseIcon } from "./icons";

/** What an Undo is handed: the rows its toast touches, which a Retry of a failed restore keeps. */
type UndoFrom = { touches?: string[] };

/**
 * A toast is one of three kinds (D-066): an Undo toast (it has `onUndo`), a warning (`type: "warning"`, with a Retry or
 * none) or a note (neither: "Already added"). One Undo toast or note shows at a time, and neither of them nor a warning
 * leaves on a timer, except a note, which leaves after `DURATION`. An Undo toast that a warning about the same rows takes
 * the Undo from is a note from then on, so it leaves after `DURATION` too.
 */
export interface Toast {
  id: string;
  message: string;
  type?: "success" | "warning";
  /** Shows an Undo button that runs this. */
  onUndo?: (from: UndoFrom) => void;
  /** Shows a Retry button that runs this: a restore that got no answer (undoWith). */
  onRetry?: () => void;
  /**
   * The rows the change behind the toast touched, as "<table>:<row id>" or "<table>:*" for a whole list (or a key the
   * device keeps, as `THEME_STORAGE`). A newer toast that touches one of them takes this toast's Undo and Retry away, so
   * an older Undo never writes over a newer change.
   */
  touches?: string[];
  /**
   * The write the toast reports, when the toast shows before it answers: if it fails, the toast goes. An Undo tapped
   * meanwhile waits for it and runs only once it has succeeded, so an Undo body waits for the write itself only when it
   * needs the write's answer (the shopping tick, the category delete, the gym set delete).
   */
  saved?: Promise<Written>;
}

interface ToastContextValue {
  showToast: (toast: Omit<Toast, "id">) => void;
  /**
   * Says a change was made that shows no toast (an add, a tick, a toggle, an edit in place: the screen shows it): the Undo
   * toast or note on screen goes, and a toast that touches one of `touches` loses its Undo and Retry.
   */
  changed: (touches: string[]) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

/** Whether two `touches` lists name a row in common ("<table>:*" names every row of its table). */
export function touchesOverlap(a: string[] = [], b: string[] = []) {
  // A key with no ":" is its whole table name
  const table = (key: string) => key.split(":")[0];
  return a.some((x) => b.some((y) => x === y || ((x.endsWith(":*") || y.endsWith(":*")) && table(x) === table(y))));
}

const isWarning = (t: Pick<Toast, "type">) => t.type === "warning";

/**
 * The toasts on screen after a change that touched `touches`: the Undo toast and the note go (the next change ends them),
 * and any toast left that touches one of the same rows loses its Undo and Retry, so an older Undo never writes over a
 * newer change.
 */
export function afterChange(shown: Toast[], touches: string[] = []) {
  return shown
    .filter(isWarning)
    .map((t) => (touchesOverlap(t.touches, touches) ? { ...t, onUndo: undefined, onRetry: undefined } : t));
}

/**
 * The toasts on screen once `incoming` shows. A warning stays above the Undo toast and replaces only a warning that says
 * the same; any other toast replaces the Undo toast or note on screen. The toasts are kept warnings first, so the Undo
 * toast or note is the last one, nearest the thumb.
 */
export function withToast(shown: Toast[], incoming: Toast) {
  if (!isWarning(incoming)) return [...afterChange(shown, incoming.touches), incoming];
  const kept = shown
    .filter((t) => !(isWarning(t) && t.message === incoming.message))
    .map((t) => (touchesOverlap(t.touches, incoming.touches) ? { ...t, onUndo: undefined, onRetry: undefined } : t));
  return [...kept.filter(isWarning), incoming, ...kept.filter((t) => !isWarning(t))];
}

/** The toasts on screen after leaving the page: only the warnings stay. */
export const afterLeaving = (shown: Toast[]) => shown.filter(isWarning);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (toastData: Omit<Toast, "id">) => {
      const id = Math.random().toString(36).slice(2);
      const newToast: Toast = { ...toastData, id };
      setToasts((prev) => withToast(prev, newToast));
      toastData.saved?.then(
        (answer) => !succeeded(answer) && removeToast(id),
        () => removeToast(id),
      );
    },
    [removeToast],
  );

  const changed = useCallback((touches: string[]) => setToasts((prev) => afterChange(prev, touches)), []);

  // Leaving the page ends its Undo toast and note; a warning stays until it is dismissed.
  const pathname = usePathname();
  const [shownOn, setShownOn] = useState(pathname);
  if (shownOn !== pathname) {
    setShownOn(pathname);
    setToasts(afterLeaving);
  }

  return (
    <ToastContext.Provider value={{ showToast, changed }}>
      {children}
      {/* One status region for the whole stack, there before any toast, so each new toast is said once; not on each
          toast, as a region added with its text is not reliably read and one inside this region would be read twice.
          aria-atomic="false": status reads its whole content by default, which would repeat the older toasts. */}
      <div className="toast-container" role="status" aria-atomic="false">
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} timed={!isWarning(t) && !t.onUndo} onExpire={removeToast}>
            <span className="toast-message">
              {t.type === "success" && <CheckIcon size={14} style={{ marginRight: "0.4rem", color: "var(--success)" }} />}
              {t.message}
            </span>
            <div className="toast-actions">
              {t.onUndo && (
                <button
                  type="button"
                  className="toast-action-btn"
                  onClick={() => {
                    const undo = t.onUndo;
                    if (undo) afterSaved(t.saved, () => undo({ touches: t.touches }));
                    removeToast(t.id);
                  }}
                >
                  Undo
                </button>
              )}
              {t.onRetry && (
                <button
                  type="button"
                  className="toast-action-btn"
                  onClick={() => {
                    t.onRetry?.();
                    removeToast(t.id);
                  }}
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                className="toast-close-btn"
                onClick={() => removeToast(t.id)}
                aria-label="Dismiss notification"
              >
                <CloseIcon size={13} />
              </button>
            </div>
          </ToastItem>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const DURATION = 5000; // how long a note stays on screen
const LINGER = 1500; // after the pointer or focus leaves, a nearly expired toast still stays this long

/** A toast on screen. A note (`timed`) counts down its time, paused while the mouse is over it or focus is inside it. */
function ToastItem({
  toast,
  timed,
  onExpire,
  children,
}: {
  toast: Toast;
  timed: boolean;
  onExpire: (id: string) => void;
  children: React.ReactNode;
}) {
  const left = useRef(DURATION);
  const since = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef({ hover: false, focus: false });

  const sync = useCallback(() => {
    if (!timed) return;
    const hold = held.current.hover || held.current.focus;
    if (hold && timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
      left.current = Math.max(left.current - (Date.now() - since.current), LINGER);
    } else if (!hold && timer.current === undefined) {
      since.current = Date.now();
      timer.current = setTimeout(() => onExpire(toast.id), left.current);
    }
  }, [onExpire, toast.id, timed]);

  useEffect(() => {
    sync();
    return () => {
      clearTimeout(timer.current);
      timer.current = undefined;
    };
  }, [sync]);

  const set = (key: "hover" | "focus", on: boolean) => {
    held.current[key] = on;
    sync();
  };

  return (
    <div
      className="toast-item"
      // Mouse only: a tap on a touch screen fires pointerenter but no leave, which would pin the toast.
      onPointerEnter={(e) => e.pointerType === "mouse" && set("hover", true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && set("hover", false)}
      onFocus={() => set("focus", true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && set("focus", false)}
    >
      {children}
    </div>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) {
    return {
      showToast: () => {},
      changed: () => {},
    };
  }
  return context;
}

/** What a write answers: a server action's `{ success }`, a plain yes or no, or nothing when it threw. */
type Written = boolean | { success?: boolean } | null | undefined;

const succeeded = (back: Written) => back === true || (!!back && typeof back === "object" && !!back.success);

/**
 * Runs an Undo once the write its toast reports (`saved`) has succeeded, at once when there is none; never when it failed
 * or gave no answer, since nothing happened to undo and the failure path has put the screen back and said why.
 */
export function afterSaved(saved: Promise<Written> | undefined, undo: () => void) {
  if (!saved) return undo();
  void saved.then(
    (answer) => succeeded(answer) && undo(),
    () => {},
  );
}

/** A refusal's reason: the `error` of a `{ success: false, error }` answer. */
const reason = (back: Written) =>
  !!back && typeof back === "object" && "error" in back && typeof back.error === "string" ? back.error : undefined;

/**
 * An Undo that writes the old state back. The screen goes back first inside `write`, which puts it right again when the
 * write fails. A write the server refused (it answered `{ success: false, error }`) shows `failed` (or what it returns
 * for the answer; by default the refusal's reason) as a warning with no Retry: the server has answered, and the same
 * restore would be refused again. A write that got no answer (it threw, or answered `null`, `undefined` or `false`)
 * shows `failed` with a Retry that runs the restore again, and that touches what the Undo's toast touched.
 * A `write` that has already told the user why it did nothing returns `true`.
 */
export function undoWith<R extends Written>(
  showToast: ToastContextValue["showToast"],
  write: () => Promise<R>,
  failed: string | ((back: Exclude<R, true> | null) => string) = (back) => reason(back) ?? "Failed to undo",
) {
  const undo = async (from?: UndoFrom) => {
    const back = await write().catch(() => null);
    if (succeeded(back)) return;
    const answered = !!back && typeof back === "object";
    showToast({
      message: typeof failed === "function" ? failed(back as Exclude<R, true> | null) : failed,
      type: "warning",
      touches: from?.touches,
      onRetry: answered ? undefined : () => void undo(from),
    });
  };
  return undo;
}
