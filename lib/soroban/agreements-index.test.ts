import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ContractCallRequest,
  GetEventsRequest,
  GetEventsResponse,
  SorobanClient,
  SorobanEvent,
} from "./client";
import {
  AGREEMENT_CREATED_TOPIC,
  EMPLOYEE_ADDED_TOPIC,
  EVENT_SCHEMA_TOPIC,
  addAgreementById,
  decodeAgreementEvent,
  detectRole,
  getAgreementsIndexCacheKey,
  loadAgreementsIndexCache,
  normalizeAgreement,
  syncAgreementsIndex,
} from "./agreements-index";

const EMPLOYER = "GEMPLOYERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const EMPLOYEE = "GEMPLOYEEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const STRANGER = "GSTRANGERAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const TOKEN = "CTOKENAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

function createdEvent(
  ledger: number,
  agreementId: number | string,
  employer = EMPLOYER,
  mode = "Payroll",
): SorobanEvent {
  return {
    ledger,
    topic: [AGREEMENT_CREATED_TOPIC, EVENT_SCHEMA_TOPIC],
    value: { agreement_id: agreementId, employer, mode },
  };
}

function employeeAddedEvent(
  ledger: number,
  agreementId: number,
  employee = EMPLOYEE,
): SorobanEvent {
  return {
    ledger,
    topic: [EMPLOYEE_ADDED_TOPIC, EVENT_SCHEMA_TOPIC],
    value: { agreement_id: agreementId, employee },
  };
}

interface FakeOptions {
  latestLedger?: number;
  pages?: GetEventsResponse[];
  agreements?: Record<string, unknown>;
  employees?: Record<string, string[]>;
  symbols?: Record<string, string>;
}

function makeFakeClient(options: FakeOptions = {}) {
  const pages = [...(options.pages ?? [])];
  const eventRequests: GetEventsRequest[] = [];
  const simulateRequests: ContractCallRequest[] = [];
  const agreements = options.agreements ?? {};
  const employees = options.employees ?? {};
  const symbols = options.symbols ?? {};
  let latestLedgerCalls = 0;

  const client: SorobanClient = {
    simulate: vi.fn(async (request: ContractCallRequest) => {
      simulateRequests.push(request);
      if (request.method === "get_agreement") {
        const id = String(request.args[0]);
        return { result: agreements[id] ?? null };
      }
      if (request.method === "get_agreement_employees") {
        const id = String(request.args[0]);
        return { result: employees[id] ?? [] };
      }
      if (request.method === "symbol") {
        return { result: symbols[request.contractId] ?? null };
      }
      throw new Error(`Unexpected method ${request.method}`);
    }),
    invoke: vi.fn(),
    getEvents: vi.fn(async (request: GetEventsRequest) => {
      eventRequests.push(request);
      return (
        pages.shift() ?? {
          events: [],
          latestLedger: options.latestLedger ?? 1000,
          cursor: undefined,
        }
      );
    }),
    getLatestLedger: vi.fn(async () => {
      latestLedgerCalls += 1;
      return options.latestLedger ?? 1000;
    }),
  };

  return {
    client,
    eventRequests,
    simulateRequests,
    get latestLedgerCalls() {
      return latestLedgerCalls;
    },
  };
}

function agreementRecord(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    employer: EMPLOYER,
    token: TOKEN,
    mode: "Payroll",
    status: "Active",
    total_amount: "1000",
    paid_amount: "250",
    created_at: 123,
    ...overrides,
  };
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("decodeAgreementEvent", () => {
  it("decodes agreement_created_event payloads", () => {
    const decoded = decodeAgreementEvent(createdEvent(50, 7, EMPLOYER, "Payroll"));
    expect(decoded).toEqual({
      type: "agreement_created",
      agreementId: "7",
      ledger: 50,
      employer: EMPLOYER,
      mode: "Payroll",
    });
  });

  it("decodes employee_added_event payloads with camelCase fields", () => {
    const decoded = decodeAgreementEvent({
      ledger: 60,
      topic: [EMPLOYEE_ADDED_TOPIC, EVENT_SCHEMA_TOPIC],
      value: { agreementId: "42", employee: EMPLOYEE },
    });
    expect(decoded).toEqual({
      type: "employee_added",
      agreementId: "42",
      ledger: 60,
      employee: EMPLOYEE,
    });
  });

  it("ignores events without the event_schema_v1 topic", () => {
    expect(
      decodeAgreementEvent({
        ledger: 1,
        topic: [AGREEMENT_CREATED_TOPIC],
        value: { agreement_id: 1, employer: EMPLOYER },
      }),
    ).toBeNull();
  });

  it("ignores unknown event names and malformed ids", () => {
    expect(
      decodeAgreementEvent({
        ledger: 1,
        topic: ["something_else", EVENT_SCHEMA_TOPIC],
        value: { agreement_id: 1, employer: EMPLOYER },
      }),
    ).toBeNull();
    expect(decodeAgreementEvent(createdEvent(1, "not-a-number"))).toBeNull();
    expect(decodeAgreementEvent(createdEvent(1, 0))).toBeNull();
  });
});

describe("detectRole", () => {
  it("detects the employer by address", () => {
    expect(detectRole({ employer: EMPLOYER, mode: "Payroll" }, EMPLOYER)).toBe(
      "employer",
    );
  });

  it("detects an explicit contributor", () => {
    expect(
      detectRole(
        { employer: EMPLOYER, mode: "Escrow", contributor: STRANGER },
        STRANGER,
      ),
    ).toBe("contributor");
  });

  it("maps employees to employee on payroll and contributor on escrow", () => {
    expect(
      detectRole({ employer: EMPLOYER, mode: "Payroll" }, EMPLOYEE, [EMPLOYEE]),
    ).toBe("employee");
    expect(
      detectRole({ employer: EMPLOYER, mode: "Escrow" }, EMPLOYEE, [EMPLOYEE]),
    ).toBe("contributor");
  });

  it("returns null for addresses that are not a party", () => {
    expect(detectRole({ employer: EMPLOYER, mode: "Payroll" }, STRANGER)).toBeNull();
  });
});

describe("normalizeAgreement", () => {
  it("normalises snake_case contract records", () => {
    expect(normalizeAgreement(agreementRecord(5))).toEqual({
      id: "5",
      employer: EMPLOYER,
      token: TOKEN,
      mode: "Payroll",
      status: "Active",
      totalAmount: 1000n,
      paidAmount: 250n,
      createdAt: 123,
      contributor: undefined,
    });
  });

  it("normalises camelCase records and lower-case enums", () => {
    const normalized = normalizeAgreement({
      agreementId: 9,
      employer: EMPLOYER,
      token: TOKEN,
      mode: "escrow",
      status: "completed",
      totalAmount: 10,
      paidAmount: "10",
    });
    expect(normalized).toMatchObject({
      id: "9",
      mode: "Escrow",
      status: "Completed",
      totalAmount: 10n,
      paidAmount: 10n,
    });
  });

  it("rejects incomplete records", () => {
    expect(normalizeAgreement(null)).toBeNull();
    expect(normalizeAgreement({ id: 1 })).toBeNull();
    expect(
      normalizeAgreement(agreementRecord(1, { status: "Unknown" })),
    ).toBeNull();
    expect(
      normalizeAgreement(agreementRecord(1, { total_amount: "abc" })),
    ).toBeNull();
  });
});

describe("syncAgreementsIndex", () => {
  const baseOptions = {
    networkId: "testnet",
    contractId: "CSTELLOPAY",
    address: EMPLOYER,
    scope: "testnet:GEMPLOYER",
  };

  it("discovers only agreements involving the address on the initial scan", async () => {
    const fake = makeFakeClient({
      latestLedger: 1000,
      pages: [
        {
          events: [
            createdEvent(990, 1),
            createdEvent(991, 2, STRANGER),
            employeeAddedEvent(995, 3, EMPLOYER),
          ],
          latestLedger: 1000,
          oldestLedger: 1,
        },
      ],
      agreements: {
        "1": agreementRecord(1),
        "3": agreementRecord(3, {
          employer: STRANGER,
          total_amount: "500",
          paid_amount: "0",
        }),
      },
      employees: { "1": [], "3": [EMPLOYER] },
      symbols: { [TOKEN]: "USDC" },
    });

    const result = await syncAgreementsIndex({
      ...baseOptions,
      client: fake.client,
      retentionLedgers: 100,
    });

    expect(fake.latestLedgerCalls).toBe(1);
    expect(fake.eventRequests[0].startLedger).toBe(901);
    expect(fake.eventRequests[0].topics).toEqual([
      [AGREEMENT_CREATED_TOPIC, EMPLOYEE_ADDED_TOPIC],
      [EVENT_SCHEMA_TOPIC],
    ]);
    expect(result.retentionLimited).toBe(true);
    expect(result.lastLedger).toBe(1000);
    expect(result.agreements.map((a) => a.id)).toEqual(["3", "1"]);
    expect(result.agreements[0]).toMatchObject({
      id: "3",
      role: "employee",
      tokenSymbol: "USDC",
      status: "Active",
      totalAmount: 500n,
    });
    expect(result.agreements[1]).toMatchObject({ id: "1", role: "employer" });

    const cached = loadAgreementsIndexCache(baseOptions.scope);
    expect(cached).toMatchObject({
      ids: ["1", "3"],
      lastLedger: 1000,
      retentionLimited: true,
    });
  });

  it("uses the cached ledger as an incremental cursor and skips old events", async () => {
    const fake = makeFakeClient({
      pages: [
        {
          events: [createdEvent(500, 1)],
          latestLedger: 500,
          oldestLedger: 1,
        },
        {
          events: [employeeAddedEvent(1005, 1, EMPLOYEE)],
          latestLedger: 1010,
          oldestLedger: 400,
        },
      ],
      agreements: { "1": agreementRecord(1) },
      employees: { "1": [EMPLOYEE] },
      symbols: { [TOKEN]: "USDC" },
    });

    await syncAgreementsIndex({ ...baseOptions, client: fake.client });
    const second = await syncAgreementsIndex({
      ...baseOptions,
      address: EMPLOYEE,
      scope: "testnet:GEMPLOYEE",
      client: fake.client,
    });

    // Different scope has no cache, so it does its own initial scan.
    expect(fake.latestLedgerCalls).toBe(2);
    expect(fake.eventRequests[1].startLedger).toBe(1);
    expect(second.agreements).toHaveLength(1);
    expect(second.agreements[0].role).toBe("employee");
  });

  it("only fetches events after the cached lastLedger", async () => {
    const fake = makeFakeClient({
      pages: [
        { events: [createdEvent(500, 1)], latestLedger: 500, oldestLedger: 1 },
        { events: [], latestLedger: 520, oldestLedger: 100 },
      ],
      agreements: { "1": agreementRecord(1) },
      employees: { "1": [] },
      symbols: { [TOKEN]: "USDC" },
    });

    await syncAgreementsIndex({ ...baseOptions, client: fake.client });
    fake.eventRequests.length = 0;
    const second = await syncAgreementsIndex({
      ...baseOptions,
      client: fake.client,
    });

    expect(fake.latestLedgerCalls).toBe(1);
    expect(fake.eventRequests[0].startLedger).toBe(501);
    expect(second.retentionLimited).toBe(false);
    expect(second.lastLedger).toBe(520);
    // Cached id is re-hydrated even when no new events arrived.
    expect(second.agreements.map((a) => a.id)).toEqual(["1"]);
    expect(loadAgreementsIndexCache(baseOptions.scope)?.lastLedger).toBe(520);
  });

  it("flags a retention gap when the cached cursor is older than oldestLedger", async () => {
    const fake = makeFakeClient({
      pages: [
        { events: [createdEvent(100, 1)], latestLedger: 100, oldestLedger: 1 },
        { events: [], latestLedger: 900, oldestLedger: 500 },
      ],
      agreements: { "1": agreementRecord(1) },
      employees: { "1": [] },
      symbols: { [TOKEN]: "USDC" },
    });

    await syncAgreementsIndex({ ...baseOptions, client: fake.client });
    const second = await syncAgreementsIndex({
      ...baseOptions,
      client: fake.client,
    });
    expect(second.retentionLimited).toBe(true);
  });

  it("pages through getEvents using the cursor", async () => {
    const fake = makeFakeClient({
      latestLedger: 50,
      pages: [
        {
          events: [createdEvent(40, 1)],
          latestLedger: 50,
          cursor: "cursor-1",
        },
        {
          events: [createdEvent(45, 2)],
          latestLedger: 50,
          cursor: "cursor-2",
        },
        { events: [], latestLedger: 50 },
      ],
      agreements: { "1": agreementRecord(1), "2": agreementRecord(2) },
      employees: { "1": [], "2": [] },
      symbols: { [TOKEN]: "USDC" },
    });

    const result = await syncAgreementsIndex({
      ...baseOptions,
      client: fake.client,
      pageLimit: 1,
    });

    expect(fake.eventRequests).toHaveLength(3);
    expect(fake.eventRequests[0].cursor).toBeUndefined();
    expect(fake.eventRequests[0].startLedger).toBe(1);
    expect(fake.eventRequests[1].cursor).toBe("cursor-1");
    expect(fake.eventRequests[1].startLedger).toBeUndefined();
    expect(fake.eventRequests[2].cursor).toBe("cursor-2");
    expect(result.agreements.map((a) => a.id)).toEqual(["2", "1"]);
  });

  it("limits agreement simulation concurrency to 5", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => index + 1);
    const agreements = Object.fromEntries(
      ids.map((id) => [String(id), agreementRecord(id)]),
    );
    let inFlight = 0;
    let maxInFlight = 0;
    const client: SorobanClient = {
      simulate: vi.fn(async (request: ContractCallRequest) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        inFlight -= 1;
        if (request.method === "get_agreement") {
          return { result: agreements[String(request.args[0])] ?? null };
        }
        if (request.method === "get_agreement_employees") return { result: [] };
        return { result: "USDC" };
      }),
      invoke: vi.fn(),
      getEvents: vi.fn(async () => ({
        events: ids.map((id) => createdEvent(10, id)),
        latestLedger: 20,
      })),
      getLatestLedger: vi.fn(async () => 20),
    };

    const result = await syncAgreementsIndex({ ...baseOptions, client });
    expect(result.agreements).toHaveLength(12);
    expect(maxInFlight).toBeLessThanOrEqual(5);
  });
});

describe("addAgreementById", () => {
  const options = {
    networkId: "testnet",
    contractId: "CSTELLOPAY",
    address: EMPLOYER,
    scope: "testnet:GEMPLOYER",
  };

  it("rejects non-numeric and zero ids before calling the contract", async () => {
    const fake = makeFakeClient();
    await expect(
      addAgreementById({ ...options, client: fake.client, agreementId: "abc" }),
    ).rejects.toThrow(/positive whole number/);
    await expect(
      addAgreementById({ ...options, client: fake.client, agreementId: "0" }),
    ).rejects.toThrow(/positive whole number/);
    expect(fake.simulateRequests).toHaveLength(0);
  });

  it("rejects ids that the contract does not know", async () => {
    const fake = makeFakeClient({ agreements: {} });
    await expect(
      addAgreementById({ ...options, client: fake.client, agreementId: "77" }),
    ).rejects.toThrow(/not found/);
  });

  it("rejects agreements the connected account is not a party to", async () => {
    const fake = makeFakeClient({
      agreements: { "5": agreementRecord(5, { employer: STRANGER }) },
      employees: { "5": [] },
    });
    await expect(
      addAgreementById({ ...options, client: fake.client, agreementId: "5" }),
    ).rejects.toThrow(/not a party/);
    expect(loadAgreementsIndexCache(options.scope)).toBeNull();
  });

  it("validates through get_agreement and caches the id", async () => {
    const fake = makeFakeClient({
      agreements: { "5": agreementRecord(5) },
      employees: { "5": [] },
      symbols: { [TOKEN]: "USDC" },
    });
    const agreement = await addAgreementById({
      ...options,
      client: fake.client,
      agreementId: "5",
    });

    expect(agreement).toMatchObject({
      id: "5",
      role: "employer",
      tokenSymbol: "USDC",
      status: "Active",
    });
    expect(fake.simulateRequests[0]).toMatchObject({
      method: "get_agreement",
      args: ["5"],
    });
    const cache = loadAgreementsIndexCache(options.scope);
    expect(cache).toMatchObject({ ids: ["5"], lastLedger: 0 });

    // Adding a second id keeps both ids in the cache.
    const fake2 = makeFakeClient({
      agreements: { "6": agreementRecord(6) },
      employees: { "6": [] },
      symbols: { [TOKEN]: "USDC" },
    });
    await addAgreementById({
      ...options,
      client: fake2.client,
      agreementId: "6",
    });
    expect(loadAgreementsIndexCache(options.scope)?.ids).toEqual(["5", "6"]);
  });

  it("falls back to an abbreviated token address when symbol simulation fails", async () => {
    const fake = makeFakeClient({
      agreements: { "5": agreementRecord(5) },
      employees: { "5": [] },
      symbols: {},
    });
    const agreement = await addAgreementById({
      ...options,
      client: fake.client,
      agreementId: "5",
    });
    expect(agreement.tokenSymbol).toBe("CTOK…AAAA");
  });

  it("uses a scope-specific cache key", () => {
    expect(getAgreementsIndexCacheKey("testnet:GABC")).toBe(
      "stellopay.agreements-index.testnet:GABC",
    );
  });
});
