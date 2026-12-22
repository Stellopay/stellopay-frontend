/**
 * Minimal Soroban RPC client helpers for stello_pay_contract interactions.
 *
 * Kept intentionally small and self-contained under lib/soroban/ so it merges
 * cleanly with the full Soroban RPC client + contract bindings PR.
 */

export type SorobanNetworkId = "stellar" | "testnet" | "futurenet";

export const SOROBAN_RPC_URLS: Record<SorobanNetworkId, string> = {
  stellar:
    process.env.NEXT_PUBLIC_SOROBAN_RPC_MAINNET ??
    "https://soroban-rpc.mainnet.stellar.gateway.fm",
  testnet:
    process.env.NEXT_PUBLIC_SOROBAN_RPC_TESTNET ??
    "https://soroban-testnet.stellar.org",
  futurenet:
    process.env.NEXT_PUBLIC_SOROBAN_RPC_FUTURENET ??
    "https://rpc-futurenet.stellar.org",
};

export const STELLO_PAY_CONTRACT_IDS: Record<SorobanNetworkId, string> = {
  stellar: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_MAINNET ?? "",
  testnet: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_TESTNET ?? "",
  futurenet: process.env.NEXT_PUBLIC_STELLO_PAY_CONTRACT_FUTURENET ?? "",
};

export type PayrollErrorCode =
  | "DisputeAlreadyRaised"
  | "NotParty"
  | "NotArbiter"
  | "InvalidPayout"
  | "ActiveDispute"
  | "MultisigRequired"
  | "UnknownContractError";

export class SorobanContractError extends Error {
  readonly code: PayrollErrorCode;
  readonly details?: string;

  constructor(code: PayrollErrorCode, message: string, details?: string) {
    super(message);
    this.name = "SorobanContractError";
    this.code = code;
    this.details = details;
  }
}

export interface ContractCallRequest {
  contractId: string;
  method: string;
  args: readonly unknown[];
  caller?: string;
  networkId: SorobanNetworkId;
}

export interface ContractCallResult<T = unknown> {
  result: T;
  txHash?: string;
}

export interface SorobanEvent {
  ledger: number;
  pagingToken?: string;
  topic: string[];
  value: unknown;
}

export interface GetEventsRequest {
  networkId: SorobanNetworkId;
  contractId: string;
  /** Topic filters: each entry matches one topic position (alternatives within the entry). */
  topics?: string[][];
  startLedger?: number;
  cursor?: string;
  limit?: number;
}

export interface GetEventsResponse {
  events: SorobanEvent[];
  latestLedger: number;
  oldestLedger?: number;
  cursor?: string;
}

export interface SorobanClient {
  simulate<T = unknown>(
    request: ContractCallRequest,
  ): Promise<ContractCallResult<T>>;
  invoke<T = unknown>(
    request: ContractCallRequest,
  ): Promise<ContractCallResult<T>>;
  getEvents(request: GetEventsRequest): Promise<GetEventsResponse>;
  getLatestLedger(networkId: SorobanNetworkId): Promise<number>;
}

export function getSorobanRpcUrl(networkId: string): string {
  if (networkId in SOROBAN_RPC_URLS) {
    return SOROBAN_RPC_URLS[networkId as SorobanNetworkId];
  }
  return SOROBAN_RPC_URLS.testnet;
}

export function getStelloPayContractId(networkId: string): string {
  if (networkId in STELLO_PAY_CONTRACT_IDS) {
    return STELLO_PAY_CONTRACT_IDS[networkId as SorobanNetworkId];
  }
  return STELLO_PAY_CONTRACT_IDS.testnet;
}

const KNOWN_PAYROLL_ERRORS: Record<PayrollErrorCode, string> = {
  DisputeAlreadyRaised: "A dispute has already been raised for this agreement.",
  NotParty: "Only the employer or contributor on this agreement can perform this action.",
  NotArbiter: "Only the configured arbiter can resolve this dispute.",
  InvalidPayout:
    "InvalidPayout: pay_employee + refund_employer must equal the remaining escrow balance.",
  ActiveDispute: "This agreement currently has an active dispute.",
  MultisigRequired:
    "Multisig approval is required to resolve this dispute. Submit and track it in the Approvals queue.",
  UnknownContractError: "Soroban contract call failed.",
};

/**
 * Maps a raw Soroban RPC or contract simulation error into a typed SorobanContractError.
 */
export function parseSorobanContractError(error: unknown): SorobanContractError {
  if (error instanceof SorobanContractError) {
    return error;
  }

  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "Soroban contract call failed.";

  const codes: PayrollErrorCode[] = [
    "DisputeAlreadyRaised",
    "NotParty",
    "NotArbiter",
    "InvalidPayout",
    "ActiveDispute",
    "MultisigRequired",
  ];

  for (const code of codes) {
    if (rawMessage.includes(code)) {
      return new SorobanContractError(
        code,
        rawMessage.includes(":") ? rawMessage : KNOWN_PAYROLL_ERRORS[code],
        rawMessage,
      );
    }
  }

  if (
    /multisig|resolve_dispute_multisig|multi-?sig/i.test(rawMessage)
  ) {
    return new SorobanContractError(
      "MultisigRequired",
      KNOWN_PAYROLL_ERRORS.MultisigRequired,
      rawMessage,
    );
  }

  return new SorobanContractError(
    "UnknownContractError",
    rawMessage || KNOWN_PAYROLL_ERRORS.UnknownContractError,
    rawMessage,
  );
}

/**
 * Default JSON-RPC Soroban client.
 */
export function createSorobanClient(
  fetcher: typeof fetch = fetch,
): SorobanClient {
  const sendRpc = async <T>(
    rpcMethod: "simulateTransaction" | "sendTransaction",
    request: ContractCallRequest,
  ): Promise<ContractCallResult<T>> => {
    const rpcUrl = getSorobanRpcUrl(request.networkId);
    const response = await fetcher(rpcUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: rpcMethod,
        params: {
          contractId: request.contractId,
          method: request.method,
          args: request.args.map((arg) =>
            typeof arg === "bigint" ? arg.toString() : arg,
          ),
          caller: request.caller,
        },
      }),
    });

    if (!response.ok) {
      throw new SorobanContractError(
        "UnknownContractError",
        `Soroban RPC request failed with status ${response.status}.`,
      );
    }

    const payload = (await response.json()) as {
      result?: T;
      txHash?: string;
      error?: { message?: string };
    };

    if (payload.error) {
      throw parseSorobanContractError(
        payload.error.message ?? "Soroban RPC returned an error.",
      );
    }

    return {
      result: payload.result as T,
      txHash: payload.txHash,
    };
  };

  const postRpc = async (
    networkId: SorobanNetworkId,
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> => {
    const response = await fetcher(getSorobanRpcUrl(networkId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });

    if (!response.ok) {
      throw new SorobanContractError(
        "UnknownContractError",
        `Soroban RPC request failed with status ${response.status}.`,
      );
    }

    const payload = (await response.json()) as {
      result?: unknown;
      error?: { message?: string };
    };

    if (payload.error) {
      throw parseSorobanContractError(
        payload.error.message ?? "Soroban RPC returned an error.",
      );
    }

    return payload.result;
  };

  return {
    simulate: <T>(request: ContractCallRequest) =>
      sendRpc<T>("simulateTransaction", request),
    invoke: <T>(request: ContractCallRequest) =>
      sendRpc<T>("sendTransaction", request),
    getEvents: async (request: GetEventsRequest) => {
      const result = (await postRpc(request.networkId, "getEvents", {
        ...(request.startLedger !== undefined
          ? { startLedger: request.startLedger }
          : {}),
        filters: [
          {
            type: "contract",
            contractIds: [request.contractId],
            ...(request.topics ? { topics: request.topics } : {}),
          },
        ],
        pagination: {
          limit: request.limit ?? 100,
          ...(request.cursor ? { cursor: request.cursor } : {}),
        },
      })) as Partial<GetEventsResponse> | undefined;

      return {
        events: Array.isArray(result?.events) ? result.events : [],
        latestLedger:
          typeof result?.latestLedger === "number" ? result.latestLedger : 0,
        oldestLedger:
          typeof result?.oldestLedger === "number"
            ? result.oldestLedger
            : undefined,
        cursor: typeof result?.cursor === "string" ? result.cursor : undefined,
      };
    },
    getLatestLedger: async (networkId: SorobanNetworkId) => {
      const result = (await postRpc(networkId, "getLatestLedger", {})) as
        | { sequence?: unknown }
        | undefined;
      if (typeof result?.sequence !== "number") {
        throw new SorobanContractError(
          "UnknownContractError",
          "Soroban RPC returned an invalid ledger response.",
        );
      }
      return result.sequence;
    },
  };
}
