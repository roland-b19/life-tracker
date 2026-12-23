import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import ErrorPage from "../app/error";
import GlobalError from "../app/global-error";

// The page error's layout pulls in the navigation, which reaches the auth setup; no sign-in is needed here.
vi.mock("@/auth", () => ({ authOptions: {} }));

// A server error reaches the browser with only a digest: the id Next prints next to the real error in the server log.
const error = Object.assign(new Error("secret detail"), { digest: "abc123" });

type Clickable = ReactElement<{ onClick?: () => void }>;

/** The first <button> in the element tree, found by walking the props (nothing is rendered). */
function findButton(node: ReactNode): Clickable | undefined {
  if (!isValidElement<{ children?: ReactNode }>(node)) return undefined;
  if (node.type === "button") return node as Clickable;
  for (const child of Children.toArray(node.props.children)) {
    const found = findButton(child);
    if (found) return found;
  }
  return undefined;
}

describe("Error pages (app/error.tsx, app/global-error.tsx)", () => {
  it("the page error shows the title, the digest as a reference and no error message, as an alert", () => {
    const html = renderToStaticMarkup(createElement(ErrorPage, { error, retry: () => {} }));
    expect(html).toContain("Something went wrong");
    expect(html).toContain("Reference: abc123");
    expect(html).toContain('role="alert"');
    expect(html).not.toContain("secret detail");
  });

  it("the page error leaves the reference out when the error carries no digest", () => {
    expect(renderToStaticMarkup(createElement(ErrorPage, { error: new Error("x"), retry: () => {} }))).not.toContain("Reference:");
  });

  it("the global error shows the title as an alert", () => {
    const html = renderToStaticMarkup(createElement(GlobalError, { retry: () => {} }));
    expect(html).toContain("Something went wrong");
    expect(html).toContain('role="alert"');
  });

  it("Try again calls retry, once, on the page error and on the global error", () => {
    const pages = [(retry: () => void) => ErrorPage({ error, retry }), (retry: () => void) => GlobalError({ retry })];
    for (const page of pages) {
      const retry = vi.fn();
      const button = findButton(page(retry));
      expect(button?.props.onClick).toBeTypeOf("function");
      button!.props.onClick!();
      expect(retry).toHaveBeenCalledTimes(1);
    }
  });
});
