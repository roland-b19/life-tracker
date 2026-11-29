import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { getTableName } from "drizzle-orm";
import { afterChange, afterLeaving, afterSaved, touchesOverlap, undoWith, withToast, type Toast } from "../app/components/toast";
import { pushSubscriptions } from "@/db/schema";

const sources = import.meta.glob("../app/**/*.{ts,tsx}", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

describe("touchesOverlap [X-UNDO-STACK, XR-02, XR-07, HTODAY-08, MORE-10]", () => {
  it("matches the same row", () => {
    expect(touchesOverlap(["wishlist_items:1"], ["wishlist_items:1"])).toBe(true);
    expect(touchesOverlap(["wishlist_items:1"], ["wishlist_items:2"])).toBe(false);
    expect(touchesOverlap(["todos:1"], ["wishlist_items:1"])).toBe(false);
  });
  it("matches a whole list with any of its rows, both ways", () => {
    expect(touchesOverlap(["meals:*"], ["meals:7"])).toBe(true);
    expect(touchesOverlap(["meals:7"], ["meals:*"])).toBe(true);
    expect(touchesOverlap(["meals:*"], ["water_logs:*"])).toBe(false);
  });
  it("reads a key with no \":\" as its whole table name, never as a cut-off one", () => {
    expect(touchesOverlap(["meal:*"], ["meals"])).toBe(false);
    expect(touchesOverlap(["meals"], ["meal:*"])).toBe(false);
    expect(touchesOverlap(["meals:*"], ["meals"])).toBe(true);
  });
  it("never matches a toast that names nothing", () => {
    expect(touchesOverlap(undefined, ["meals:7"])).toBe(false);
    expect(touchesOverlap(["meals:7"], undefined)).toBe(false);
  });
});

// D-066: one Undo toast or note at a time, replaced by the next toast and ended by the next change or page; warnings stay
// above it until dismissed, each said once.
describe("the toasts on screen [D-066]", () => {
  const undo = (id: string, touches = [`wishlist_items:${id}`]): Toast => ({ id, message: `Removed ${id}`, type: "success", onUndo: () => {}, touches });
  const note = (id: string): Toast => ({ id, message: "Already added", type: "success" });
  const warning = (id: string, message = "You're offline. Nothing was saved.", extra: Partial<Toast> = {}): Toast => ({ id, message, type: "warning", ...extra });
  const ids = (shown: Toast[]) => shown.map((t) => t.id);

  it("a new Undo toast or note replaces the one on screen", () => {
    expect(ids(withToast([undo("a")], undo("b")))).toEqual(["b"]);
    expect(ids(withToast([undo("a")], note("n")))).toEqual(["n"]);
    expect(ids(withToast([note("n")], undo("a")))).toEqual(["a"]);
  });
  it("a warning stacks above the Undo toast and keeps it", () => {
    const shown = withToast([undo("a")], warning("w"));
    expect(ids(shown)).toEqual(["w", "a"]);
    expect(shown[1].onUndo).toBeTypeOf("function");
    expect(ids(withToast(shown, undo("b")))).toEqual(["w", "b"]);
  });
  it("the same warning twice is on screen once, the newer one; other warnings stack", () => {
    expect(ids(withToast([warning("w1"), undo("a")], warning("w2")))).toEqual(["w2", "a"]);
    expect(ids(withToast([warning("w1")], warning("w2", "Failed to undo")))).toEqual(["w1", "w2"]);
  });
  it("a newer toast takes Undo and Retry from a warning about the same rows", () => {
    const failed = warning("w", "Failed to undo", { onRetry: () => {}, touches: ["wishlist_items:1"] });
    const shown = withToast([failed], undo("1"));
    expect(ids(shown)).toEqual(["w", "1"]);
    expect(shown[0].onRetry).toBeUndefined();
    expect(withToast([failed], undo("2"))[0].onRetry).toBeTypeOf("function");
  });
  it("a warning about the rows of the Undo toast takes its Undo away", () => {
    const shown = withToast([undo("1")], warning("w", "Failed to save", { touches: ["wishlist_items:1"] }));
    expect(shown[1].onUndo).toBeUndefined();
  });
  it("a change with no toast ends the Undo toast and the note, and keeps the warnings", () => {
    expect(ids(afterChange([warning("w"), undo("a")], ["todos:9"]))).toEqual(["w"]);
    expect(ids(afterChange([note("n")], []))).toEqual([]);
    const failed = warning("w", "Failed to undo", { onRetry: () => {}, touches: ["todos:9"] });
    expect(afterChange([failed], ["todos:9"])[0].onRetry).toBeUndefined();
    expect(afterChange([failed], ["todos:8"])[0].onRetry).toBeTypeOf("function");
  });
  it("leaving the page keeps only the warnings", () => {
    expect(ids(afterLeaving([warning("w"), undo("a")]))).toEqual(["w"]);
    expect(ids(afterLeaving([note("n")]))).toEqual([]);
  });
  it("only a note leaves on a timer", () => {
    expect(sources["../app/components/toast.tsx"]).toContain("timed={!isWarning(t) && !t.onUndo}");
  });
});

// conventions.md, Undo (D-047): a Retry is for an answer that never came; a refusal is the server's answer, so the
// warning says it and offers nothing to try again.
describe("undoWith offers Retry only when no answer came [D-047]", () => {
  const undoAnswering = async (write: () => Promise<unknown>) => {
    const showToast = vi.fn();
    await undoWith(showToast, write as () => Promise<{ success?: boolean } | null>)({ touches: ["meals:1"] });
    return showToast.mock.calls.map(([toast]) => ({ message: toast.message, retry: typeof toast.onRetry === "function", touches: toast.touches }));
  };

  it("shows a refusal's reason (by default) with no Retry", async () => {
    expect(await undoAnswering(async () => ({ success: false, error: "This item no longer exists." }))).toEqual([
      { message: "This item no longer exists.", retry: false, touches: ["meals:1"] },
    ]);
  });
  it("keeps a Retry when the write did not answer, threw or said no", async () => {
    for (const write of [async () => null, async () => undefined, async () => false, () => Promise.reject(new Error("lost"))]) {
      expect(await undoAnswering(write)).toEqual([{ message: "Failed to undo", retry: true, touches: ["meals:1"] }]);
    }
  });
  it("says nothing when the write succeeded", async () => {
    expect(await undoAnswering(async () => ({ success: true }))).toEqual([]);
    expect(await undoAnswering(async () => true)).toEqual([]);
  });
});

// conventions.md, Undo keys: the toast waits for the write it reports (`saved`) before it runs an Undo, so an Undo tapped
// before the write answers still undoes it once it succeeds, and one whose write failed writes nothing.
describe("an Undo runs once the toast's write has succeeded, never after it failed", () => {
  // A write that answers when the test says so.
  const pending = () => {
    let answer: (back: unknown) => void = () => {};
    let fail: () => void = () => {};
    const saved = new Promise<{ success?: boolean } | boolean | null | undefined>((resolve, reject) => {
      answer = resolve as (back: unknown) => void;
      fail = () => reject(new Error("lost"));
    });
    return { saved, answer, fail };
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("is the provider's Undo button", () => {
    expect(sources["../app/components/toast.tsx"]).toContain("if (undo) afterSaved(t.saved, () => undo({ touches: t.touches }));");
  });
  it("runs at once when the toast reports no write", () => {
    const undo = vi.fn();
    afterSaved(undefined, undo);
    expect(undo).toHaveBeenCalledTimes(1);
  });
  it("tapped while the write is out, runs once it succeeds", async () => {
    for (const back of [{ success: true }, true]) {
      const write = pending();
      const undo = vi.fn();
      afterSaved(write.saved, undo);
      await tick();
      expect(undo).not.toHaveBeenCalled();
      write.answer(back);
      await tick();
      expect(undo).toHaveBeenCalledTimes(1);
    }
  });
  it("never runs when the write was refused, gave no answer or threw", async () => {
    const ends: ((w: ReturnType<typeof pending>) => void)[] = [
      (w) => w.answer({ success: false, error: "No" }),
      (w) => w.answer(null),
      (w) => w.answer(undefined),
      (w) => w.answer(false),
      (w) => w.fail(),
    ];
    for (const end of ends) {
      const write = pending();
      const undo = vi.fn();
      afterSaved(write.saved, undo);
      end(write);
      await tick();
      expect(undo).not.toHaveBeenCalled();
    }
  });
});

// conventions.md, Undo keys: a toast with Undo names the rows it touches, so a newer toast about one of them takes its Undo
// away. The theme toast names the key the device keeps it under (D-047).
describe("every Undo toast in app/ names the rows it touches [D-040]", () => {
  const files = Object.entries(sources);
  it("finds the sources", () => {
    expect(files.length).toBeGreaterThan(30);
  });
  it.each(files)("%s", (file, text) => {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const missing: number[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const props = new Map(node.properties.flatMap((p) => (p.name ? [[p.name.getText(source), p] as const] : [])));
        const undo = props.get("onUndo");
        // `onUndo: undefined` takes an Undo away; it shows none.
        const shows = undo && !(ts.isPropertyAssignment(undo) && undo.initializer.getText(source) === "undefined");
        if (shows && !props.has("touches")) missing.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(missing, "lines of toasts with an Undo and no touches").toEqual([]);
  });
});

// conventions.md, Undo keys: a change that shows no toast says which rows it touched, so a warning's Retry about one of
// them goes (D-066).
describe("every changed() call in app/ names the rows it touches [D-066]", () => {
  it.each(Object.entries(sources))("%s", (file, text) => {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const bare: number[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node) && /(^|\.)changed$/.test(node.expression.getText(source))) {
        const [arg] = node.arguments;
        const empty = !arg || (ts.isArrayLiteralExpression(arg) && arg.elements.length === 0);
        if (empty) bare.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(bare, "lines of changed() calls that name no rows").toEqual([]);
  });
});

describe('the "Reminders enabled" toast names the subscription row it saved [D-040]', () => {
  it("touches the push_subscriptions row the save answered", () => {
    const file = "../app/todos/todos-client.tsx";
    const source = ts.createSourceFile(file, sources[file], ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const found: string[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isObjectLiteralExpression(node)) {
        const value = (name: string) =>
          node.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(source) === name)?.initializer.getText(source);
        if (value("message") === '"Reminders enabled"') found.push(value("touches") ?? "none");
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    // The saved row's id, under the table the Undo deletes it from.
    expect(found).toEqual([`[\`${getTableName(pushSubscriptions)}:\${res.subscription.id}\`]`]);
  });
});
