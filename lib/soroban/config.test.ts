import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getConfiguredSorobanRpcOrigins,
  getSorobanConfig,
  isLoopbackHttpUrl,
  SOROBAN_NETWORK_PASSPHRASES,
} from "./config";

const VALID_CONTRACT_ID =
  "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";

describe("lib/soroban/config", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns null for unsupported networks", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET",
      "https://soroban-testnet.stellar.org",
    );
    vi.stubEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_TESTNET", VALID_CONTRACT_ID);

    expect(
      getSorobanConfig({ id: "unknown-chain", name: "Unknown" }),
    ).toBeNull();
  });

  it("returns null when RPC URL or contract ID is missing", () => {
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET", "");
    vi.stubEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_TESTNET", VALID_CONTRACT_ID);
    expect(getSorobanConfig({ id: "testnet", name: "Testnet" })).toBeNull();

    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET",
      "https://soroban-testnet.stellar.org",
    );
    vi.stubEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_TESTNET", "");
    expect(getSorobanConfig({ id: "testnet", name: "Testnet" })).toBeNull();
  });

  it("returns null when RPC URL or contract ID is invalid", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET",
      "http://soroban-testnet.stellar.org",
    );
    vi.stubEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_TESTNET", VALID_CONTRACT_ID);
    expect(getSorobanConfig({ id: "testnet", name: "Testnet" })).toBeNull();

    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET",
      "https://user:pass@soroban-testnet.stellar.org",
    );
    expect(getSorobanConfig({ id: "testnet", name: "Testnet" })).toBeNull();

    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET", "not-a-url");
    expect(getSorobanConfig({ id: "testnet", name: "Testnet" })).toBeNull();

    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET",
      "https://soroban-testnet.stellar.org",
    );
    vi.stubEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_TESTNET", "GABC123");
    expect(getSorobanConfig({ id: "testnet", name: "Testnet" })).toBeNull();
  });

  it("resolves and normalizes valid config for mainnet, testnet, and futurenet", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET",
      "https://mainnet.sorobanrpc.com///",
    );
    vi.stubEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_MAINNET", VALID_CONTRACT_ID);

    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET",
      "http://localhost:8000/soroban/rpc/",
    );
    vi.stubEnv("NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_TESTNET", VALID_CONTRACT_ID);

    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_FUTURENET",
      "https://rpc-futurenet.stellar.org",
    );
    vi.stubEnv(
      "NEXT_PUBLIC_STELLOPAY_CONTRACT_ID_FUTURENET",
      VALID_CONTRACT_ID,
    );

    expect(getSorobanConfig({ id: "stellar", name: "Stellar" })).toEqual({
      rpcUrl: "https://mainnet.sorobanrpc.com",
      passphrase: SOROBAN_NETWORK_PASSPHRASES.stellar,
      contractId: VALID_CONTRACT_ID,
    });

    expect(getSorobanConfig({ id: "testnet", name: "Testnet" })).toEqual({
      rpcUrl: "http://localhost:8000/soroban/rpc",
      passphrase: SOROBAN_NETWORK_PASSPHRASES.testnet,
      contractId: VALID_CONTRACT_ID,
    });

    expect(getSorobanConfig({ id: "futurenet", name: "Futurenet" })).toEqual({
      rpcUrl: "https://rpc-futurenet.stellar.org",
      passphrase: SOROBAN_NETWORK_PASSPHRASES.futurenet,
      contractId: VALID_CONTRACT_ID,
    });
  });

  it("identifies loopback http URLs accurately", () => {
    expect(isLoopbackHttpUrl("http://localhost:8000/rpc")).toBe(true);
    expect(isLoopbackHttpUrl("http://127.0.0.1:8000")).toBe(true);
    expect(isLoopbackHttpUrl("https://localhost:8000")).toBe(false);
    expect(isLoopbackHttpUrl("http://example.com")).toBe(false);
    expect(isLoopbackHttpUrl("not a url")).toBe(false);
  });

  it("returns unique valid origins from getConfiguredSorobanRpcOrigins", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_MAINNET",
      "https://rpc-a.example.com/v1",
    );
    vi.stubEnv(
      "NEXT_PUBLIC_SOROBAN_RPC_URL_TESTNET",
      "https://rpc-a.example.com/v2",
    );
    vi.stubEnv("NEXT_PUBLIC_SOROBAN_RPC_URL_FUTURENET", "http://bad.example");

    expect(getConfiguredSorobanRpcOrigins()).toEqual([
      "https://rpc-a.example.com",
    ]);
  });
});
