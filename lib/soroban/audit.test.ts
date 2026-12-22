import { describe, expect, it, vi } from "vitest";
import {
  createSorobanAuditRpcClient,
  decodeEmployerAuditPage,
  decodeLifecycleAuditEntry,
  decodeOptionLifecycleAuditEntry,
  decodeU64Result,
  getAuditEntriesByEmployer,
  getAuditEntry,
  getAuditEntryCount,
  getAuditRetention,
  mapLifecycleEntryToAuditEvent,
  mapLifecycleEntriesToAuditEvents,
  type SorobanAuditRpcClient,
} from "./audit";

const ACTOR = "GA4GYKB4JP2K7UABH4GJ6Y5K7UABH4GJ6Y5K7UABH4GJ6Y5K7UABH4GJ6";
const EMPLOYER = "GB2WXYZ6J5K7UABH4GJ6Y5K7UABH4GJ6Y5K7UABH4GJ6Y5K7UABH4GJ6";
const SUBJECT = "GC3XYZ6J5K7UABH4GJ6Y5K7UABH4GJ6Y5K7UABH4GJ6Y5K7UABH4GJ6";
const CONTRACT_ID = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

// Captured from a `get_audit_entries_by_employer` simulation response. The
// inner `retval` uses the JSON ScVal representation of EmployerAuditPage with
// two LifecycleAuditEntry values (one populated, one with all Options None).
const employerAuditPageFixture = {
  map: [
    {
      key: { symbol: "entries" },
      val: {
        vec: [
          {
            map: [
              { key: { symbol: "id" }, val: { u64: "7" } },
              { key: { symbol: "timestamp" }, val: { u64: "1764000000" } },
              { key: { symbol: "actor" }, val: { address: ACTOR } },
              {
                key: { symbol: "event" },
                val: { vec: [{ symbol: "AgreementCreated" }] },
              },
              { key: { symbol: "agreement_id" }, val: { u128: "42" } },
              { key: { symbol: "subject" }, val: { address: SUBJECT } },
              { key: { symbol: "amount" }, val: { i128: "10000000" } },
              {
                key: { symbol: "external_log_id" },
                val: { option: { u64: "3" } },
              },
            ],
          },
          {
            map: [
              { key: { symbol: "id" }, val: { u64: "8" } },
              { key: { symbol: "timestamp" }, val: { u64: "1764003600" } },
              { key: { symbol: "actor" }, val: { address: ACTOR } },
              { key: { symbol: "event" }, val: { symbol: "DisputeRaised" } },
              { key: { symbol: "agreement_id" }, val: { u128: "42" } },
              { key: { symbol: "subject" }, val: { void: null } },
              { key: { symbol: "amount" }, val: { void: null } },
              { key: { symbol: "external_log_id" }, val: { void: null } },
            ],
          },
        ],
      },
    },
    {
      key: { symbol: "next_start_id" },
      val: { option: { u64: "9" } },
    },
  ],
};

describe("lib/soroban/audit.ts decoders", () => {
  it("decodes EmployerAuditPage and mirrors LifecycleAuditEntry fields", () => {
    const page = decodeEmployerAuditPage(employerAuditPageFixture);

    expect(page.nextStartId).toBe(9);
    expect(page.entries).toHaveLength(2);

    expect(page.entries[0]).toEqual({
      id: 7,
      timestamp: 1764000000,
      actor: ACTOR,
      event: "AgreementCreated",
      agreementId: "42",
      subject: SUBJECT,
      amount: BigInt(10000000),
      externalLogId: 3,
    });

    expect(page.entries[1]).toEqual({
      id: 8,
      timestamp: 1764003600,
      actor: ACTOR,
      event: "DisputeRaised",
      agreementId: "42",
      subject: null,
      amount: null,
      externalLogId: null,
    });
  });

  it("decodes a single LifecycleAuditEntry and Option results", () => {
    const entry = decodeLifecycleAuditEntry({
      id: 12,
      timestamp: 1764010000,
      actor: ACTOR,
      event: "AgreementActivated",
      agreement_id: "9007199254740993",
      subject: null,
      amount: "-2500",
      external_log_id: null,
    });

    expect(entry.agreementId).toBe("9007199254740993");
    expect(entry.amount).toBe(BigInt(-2500));
    expect(decodeOptionLifecycleAuditEntry({ void: null })).toBeNull();
  });

  it("decodes u64 scalar results including audit retention 0", () => {
    expect(decodeU64Result({ u64: "250" }, "audit_retention")).toBe(250);
    expect(decodeU64Result({ u64: "0" }, "audit_retention")).toBe(0);
  });

  it("rejects a LifecycleAuditEntry missing required fields", () => {
    expect(() =>
      decodeLifecycleAuditEntry({
        id: 1,
        timestamp: 2,
        actor: ACTOR,
        event: "AgreementCreated",
      }),
    ).toThrow(/agreement_id/i);
  });
});

describe("lib/soroban/audit.ts mapping", () => {
  it("maps on-chain entries to AuditEvent with source chain and agreementId", () => {
    const page = decodeEmployerAuditPage(employerAuditPageFixture);
    const mapped = mapLifecycleEntryToAuditEvent(page.entries[0]);

    expect(mapped.id).toBe("chain-7");
    expect(mapped.source).toBe("chain");
    expect(mapped.agreementId).toBe("42");
    expect(mapped.type).toBe("agreement_created");
    expect(mapped.timestamp).toBe(new Date(1764000000 * 1000).toISOString());
    expect(mapped.summary).toContain("#42");
    expect(mapped.details).toMatchObject({
      chainEntryId: 7,
      agreementId: "42",
      actor: ACTOR,
      subject: SUBJECT,
      amount: "10000000",
      externalLogId: 3,
    });
  });

  it("maps a list of entries and preserves event severity", () => {
    const page = decodeEmployerAuditPage(employerAuditPageFixture);
    const mapped = mapLifecycleEntriesToAuditEvents(page.entries);

    expect(mapped).toHaveLength(2);
    expect(mapped[1].type).toBe("dispute_raised");
    expect(mapped[1].severity).toBe("warning");
    expect(mapped[1].details?.subject).toBeUndefined();
  });
});

describe("lib/soroban/audit.ts bindings", () => {
  function createMockClient(result: unknown): {
    client: SorobanAuditRpcClient;
    simulate: ReturnType<typeof vi.fn>;
  } {
    const simulate = vi.fn().mockResolvedValue(result);
    return { client: { simulate }, simulate };
  }

  it("calls get_audit_entries_by_employer with employer, startId and limit", async () => {
    const { client, simulate } = createMockClient({
      result: employerAuditPageFixture,
    });

    const page = await getAuditEntriesByEmployer({
      employer: EMPLOYER,
      startId: 9,
      limit: 5,
      networkId: "testnet",
      contractId: CONTRACT_ID,
      client,
    });

    expect(simulate).toHaveBeenCalledWith({
      contractId: CONTRACT_ID,
      method: "get_audit_entries_by_employer",
      args: [EMPLOYER, 9, 5],
      networkId: "testnet",
    });
    expect(page.entries).toHaveLength(2);
    expect(page.nextStartId).toBe(9);
  });

  it("calls get_audit_retention and get_audit_entry_count", async () => {
    const retentionClient = createMockClient({ u64: "500" });
    await expect(
      getAuditRetention({
        contractId: CONTRACT_ID,
        networkId: "testnet",
        client: retentionClient.client,
      }),
    ).resolves.toBe(500);
    expect(retentionClient.simulate).toHaveBeenCalledWith({
      contractId: CONTRACT_ID,
      method: "get_audit_retention",
      args: [],
      networkId: "testnet",
    });

    const countClient = createMockClient({ u64: "42" });
    await expect(
      getAuditEntryCount({
        contractId: CONTRACT_ID,
        networkId: "testnet",
        client: countClient.client,
      }),
    ).resolves.toBe(42);
  });

  it("calls get_audit_entry and decodes Option results", async () => {
    const noneClient = createMockClient({ void: null });
    await expect(
      getAuditEntry(99, {
        contractId: CONTRACT_ID,
        networkId: "testnet",
        client: noneClient.client,
      }),
    ).resolves.toBeNull();

    const entryClient = createMockClient({
      map: [
        { key: { symbol: "id" }, val: { u64: "3" } },
        { key: { symbol: "timestamp" }, val: { u64: "1764000000" } },
        { key: { symbol: "actor" }, val: { address: ACTOR } },
        { key: { symbol: "event" }, val: { symbol: "ArbiterSet" } },
        { key: { symbol: "agreement_id" }, val: { u128: "0" } },
        { key: { symbol: "subject" }, val: { address: SUBJECT } },
        { key: { symbol: "amount" }, val: { void: null } },
        { key: { symbol: "external_log_id" }, val: { void: null } },
      ],
    });
    const entry = await getAuditEntry(3, {
      contractId: CONTRACT_ID,
      networkId: "testnet",
      client: entryClient.client,
    });
    expect(entry?.event).toBe("ArbiterSet");
    expect(entry?.agreementId).toBe("0");
  });

  it("sends a JSON-RPC simulateTransaction request through the default client", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ result: { retval: { u64: "12" } } }),
    });
    const client = createSorobanAuditRpcClient(
      fetchMock as unknown as typeof fetch,
    );

    const result = await client.simulate({
      contractId: CONTRACT_ID,
      method: "get_audit_retention",
      args: [],
      networkId: "testnet",
    });

    expect(result).toEqual({ u64: "12" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("soroban-testnet.stellar.org");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.method).toBe("simulateTransaction");
    expect(body.params).toMatchObject({
      contractId: CONTRACT_ID,
      method: "get_audit_retention",
      args: [],
    });
  });

  it("requires an employer address", async () => {
    const { client } = createMockClient({});
    await expect(
      getAuditEntriesByEmployer({
        employer: "   ",
        contractId: CONTRACT_ID,
        client,
      }),
    ).rejects.toMatchObject({ code: "config" });
  });
});
