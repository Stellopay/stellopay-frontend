/**
 * Tests for lib/recipients-store.ts
 */

import { describe, it, expect, beforeEach } from "vitest";
import {
  loadRecipients,
  saveRecipients,
  recipientsKey,
  recipientSchema,
  type Recipient,
} from "./recipients-store";

const SCOPE = "GABC1234TEST";

function makeRecipient(id: string): Recipient {
  return {
    id,
    name: `Recipient ${id}`,
    address: `G${id.padEnd(55, "A")}`,
    createdAt: "2024-01-01T00:00:00Z",
  };
}

beforeEach(() => {
  if (typeof localStorage !== "undefined") {
    localStorage.clear();
  }
});

describe("recipientsKey", () => {
  it("produces the correct storage key", () => {
    expect(recipientsKey("myScope")).toBe("stellopay_recipients_myScope");
  });
});

describe("loadRecipients", () => {
  it("returns an empty array when nothing is stored", () => {
    expect(loadRecipients(SCOPE)).toEqual([]);
  });

  it("returns stored recipients after a save", () => {
    const recipients = [makeRecipient("r1"), makeRecipient("r2")];
    saveRecipients(SCOPE, recipients);
    const loaded = loadRecipients(SCOPE);
    expect(loaded).toHaveLength(2);
    expect(loaded.map((r) => r.id).sort()).toEqual(["r1", "r2"]);
  });

  it("isolates data between scopes", () => {
    saveRecipients("scope-a", [makeRecipient("a1")]);
    saveRecipients("scope-b", [makeRecipient("b1")]);
    expect(loadRecipients("scope-a").map((r) => r.id)).toEqual(["a1"]);
    expect(loadRecipients("scope-b").map((r) => r.id)).toEqual(["b1"]);
  });

  it("drops records that fail schema validation", () => {
    const key = recipientsKey(SCOPE);
    // Write a mix of valid and invalid records directly to localStorage
    localStorage.setItem(
      key,
      JSON.stringify([
        makeRecipient("valid"),
        { id: "bad" }, // missing required fields
        { id: "", name: "empty-id", address: "G...", createdAt: "x" }, // id too short
      ]),
    );
    const loaded = loadRecipients(SCOPE);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe("valid");
  });

  it("returns empty array when stored JSON is not an array", () => {
    localStorage.setItem(recipientsKey(SCOPE), JSON.stringify({ id: "r1" }));
    expect(loadRecipients(SCOPE)).toEqual([]);
  });

  it("returns empty array when stored value is malformed JSON", () => {
    localStorage.setItem(recipientsKey(SCOPE), "not json at all");
    expect(loadRecipients(SCOPE)).toEqual([]);
  });
});

describe("saveRecipients", () => {
  it("persists recipients and they can be loaded back", () => {
    const recipients = [makeRecipient("r1")];
    const ok = saveRecipients(SCOPE, recipients);
    expect(ok).toBe(true);
    expect(loadRecipients(SCOPE)).toHaveLength(1);
  });

  it("overwrites existing recipients on a second save", () => {
    saveRecipients(SCOPE, [makeRecipient("r1"), makeRecipient("r2")]);
    saveRecipients(SCOPE, [makeRecipient("r3")]);
    const loaded = loadRecipients(SCOPE);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].id).toBe("r3");
  });
});

describe("recipientSchema", () => {
  it("accepts a valid recipient with optional label", () => {
    const result = recipientSchema.safeParse({
      id: "r1",
      name: "Alice",
      address: "GABC",
      label: "payroll",
      createdAt: "2024-01-01T00:00:00Z",
    });
    expect(result.success).toBe(true);
  });

  it("accepts a valid recipient without label", () => {
    const result = recipientSchema.safeParse({
      id: "r1",
      name: "Bob",
      address: "GABC",
      createdAt: "2024-01-01T00:00:00Z",
    });
    expect(result.success).toBe(true);
  });

  it("rejects when id is empty", () => {
    const result = recipientSchema.safeParse({
      id: "",
      name: "Alice",
      address: "GABC",
      createdAt: "2024-01-01T00:00:00Z",
    });
    expect(result.success).toBe(false);
  });

  it("rejects when name is missing", () => {
    const result = recipientSchema.safeParse({
      id: "r1",
      address: "GABC",
      createdAt: "2024-01-01T00:00:00Z",
    });
    expect(result.success).toBe(false);
  });
});
