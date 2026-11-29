import { describe, expect, it } from "vitest";
import { assertLocalDatabase, workerUrl } from "./local-db";

describe("assertLocalDatabase", () => {
  it("accepts a local host", () => {
    expect(() => assertLocalDatabase("postgresql://u:p@127.0.0.1:5432/db")).not.toThrow();
    expect(() => assertLocalDatabase("postgresql://u:p@localhost/db")).not.toThrow();
  });

  it("refuses a remote host", () => {
    expect(() => assertLocalDatabase("postgresql://u:p@db.example.com/db")).toThrow("local database");
  });

  it("refuses a host or hostaddr parameter, which pg lets override the URL's host", () => {
    expect(() => assertLocalDatabase("postgresql://u:p@127.0.0.1/db?host=remote.example.com")).toThrow("local database");
    expect(() => assertLocalDatabase("postgresql://u:p@127.0.0.1/db?hostaddr=203.0.113.5")).toThrow("local database");
    expect(() => assertLocalDatabase("postgresql://u:p@127.0.0.1/db?HostAddr=203.0.113.5")).toThrow("local database");
  });
});

describe("workerUrl", () => {
  it("always adds the worker suffix, even when the name already ends in one", () => {
    expect(workerUrl("postgresql://u:p@127.0.0.1/life_tracker_test", 2)).toBe("postgresql://u:p@127.0.0.1/life_tracker_test_w2");
    expect(workerUrl("postgresql://u:p@127.0.0.1/life_tracker_test_w2", "2")).toBe("postgresql://u:p@127.0.0.1/life_tracker_test_w2_w2");
  });
});
