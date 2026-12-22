/**
 * Minimal, dependency-free Soroban ScVal + XDR helpers.
 *
 * The app does not ship `@stellar/stellar-sdk`; this module implements only the
 * subset needed by `lib/soroban/rbac.ts` (Stellar addresses, contract roles,
 * vecs, symbols/strings, bools) and the read/write transaction envelope pieces
 * required to talk to Soroban RPC. Keeping it dependency-free makes the RBAC
 * bindings merge cleanly with the broader Soroban client work (issue #1309).
 */

// ---------------------------------------------------------------------------
// Base64 helpers (SSR + jsdom safe, no Buffer dependency)
// ---------------------------------------------------------------------------

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;

    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length
      ? BASE64_ALPHABET[((b1 & 0x0f) << 2) | (b2 >> 6)]
      : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[b2 & 0x3f] : "=";
  }
  return out;
}

export function base64ToBytes(value: string): Uint8Array {
  const normalized = value.replace(/\s+/g, "");
  const lookup: Record<string, number> = {};
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    lookup[BASE64_ALPHABET[i]] = i;
  }

  const clean = normalized.replace(/=+$/, "");
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;

  for (const char of clean) {
    const idx = lookup[char];
    if (idx === undefined) {
      throw new Error("Invalid base64 input.");
    }
    buffer = (buffer << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }

  return Uint8Array.from(out);
}

// ---------------------------------------------------------------------------
// StrKey (base32 + CRC16-XModem) for G... accounts and C... contracts
// ---------------------------------------------------------------------------

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/=+$/, "");
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;

  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) {
      throw new Error("Invalid StrKey base32 character.");
    }
    buffer = (buffer << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }

  return Uint8Array.from(out);
}

function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;

  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(buffer >> bits) & 0x1f];
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(buffer << (5 - bits)) & 0x1f];
  }
  return out;
}

function crc16Xmodem(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i += 1) {
      crc = (crc & 0x8000) !== 0 ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xffff;
    }
  }
  return crc;
}

export interface DecodedStrKey {
  version: number;
  payload: Uint8Array;
}

export function decodeStrKey(value: string): DecodedStrKey {
  const raw = base32Decode(value.trim());
  if (raw.length !== 35) {
    throw new Error("Invalid StrKey length.");
  }
  const version = raw[0];
  const payload = raw.slice(1, 33);
  const checksum = raw[33] | (raw[34] << 8);
  const expected = crc16Xmodem(raw.slice(0, 33));
  if (checksum !== expected) {
    throw new Error("Invalid StrKey checksum.");
  }
  return { version, payload };
}

export function encodeStrKey(version: number, payload: Uint8Array): string {
  if (payload.length !== 32) {
    throw new Error("StrKey payload must be 32 bytes.");
  }
  const body = new Uint8Array(33);
  body[0] = version;
  body.set(payload, 1);
  const crc = crc16Xmodem(body);
  const full = new Uint8Array(35);
  full.set(body, 0);
  full[33] = crc & 0xff;
  full[34] = (crc >> 8) & 0xff;
  return base32Encode(full);
}

const ACCOUNT_ID_VERSION = 6 << 3; // 48
const CONTRACT_ID_VERSION = 2 << 3; // 16

export function isValidAccountAddress(value: string): boolean {
  try {
    return decodeStrKey(value).version === ACCOUNT_ID_VERSION;
  } catch {
    return false;
  }
}

export function isValidContractAddress(value: string): boolean {
  try {
    return decodeStrKey(value).version === CONTRACT_ID_VERSION;
  } catch {
    return false;
  }
}

export function accountAddressToBytes(address: string): Uint8Array {
  const decoded = decodeStrKey(address);
  if (decoded.version !== ACCOUNT_ID_VERSION) {
    throw new Error("Expected a Stellar G-account address.");
  }
  return decoded.payload;
}

export function contractAddressToBytes(address: string): Uint8Array {
  const decoded = decodeStrKey(address);
  if (decoded.version !== CONTRACT_ID_VERSION) {
    throw new Error("Expected a Stellar C-contract address.");
  }
  return decoded.payload;
}

export function bytesToAccountAddress(bytes: Uint8Array): string {
  return encodeStrKey(ACCOUNT_ID_VERSION, bytes);
}

export function bytesToContractAddress(bytes: Uint8Array): string {
  return encodeStrKey(CONTRACT_ID_VERSION, bytes);
}

// ---------------------------------------------------------------------------
// XDR writer / reader
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export class XdrWriter {
  private readonly parts: Uint8Array[] = [];
  private length = 0;

  writeBytes(bytes: Uint8Array): this {
    this.parts.push(bytes);
    this.length += bytes.length;
    return this;
  }

  writeFixed(bytes: Uint8Array): this {
    return this.writeBytes(bytes);
  }

  writeU32(value: number): this {
    const normalized = value >>> 0;
    return this.writeBytes(
      Uint8Array.from([
        (normalized >>> 24) & 0xff,
        (normalized >>> 16) & 0xff,
        (normalized >>> 8) & 0xff,
        normalized & 0xff,
      ]),
    );
  }

  writeI32(value: number): this {
    return this.writeU32(value | 0);
  }

  writeU64(value: bigint): this {
    const unsigned = BigInt.asUintN(64, value);
    const hi = Number((unsigned >> 32n) & 0xffffffffn);
    const lo = Number(unsigned & 0xffffffffn);
    return this.writeU32(hi).writeU32(lo);
  }

  writeI64(value: bigint): this {
    return this.writeU64(BigInt.asUintN(64, value));
  }

  writeOpaque(bytes: Uint8Array): this {
    this.writeU32(bytes.length);
    this.writeBytes(bytes);
    const padding = (4 - (bytes.length % 4)) % 4;
    if (padding > 0) {
      this.writeBytes(new Uint8Array(padding));
    }
    return this;
  }

  writeString(value: string): this {
    return this.writeOpaque(textEncoder.encode(value));
  }

  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.length);
    let offset = 0;
    for (const part of this.parts) {
      out.set(part, offset);
      offset += part.length;
    }
    return out;
  }
}

export class XdrReader {
  private readonly view: DataView;
  private offset = 0;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    );
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  readU32(): number {
    this.ensure(4);
    const value = this.view.getUint32(this.offset, false);
    this.offset += 4;
    return value;
  }

  readI32(): number {
    this.ensure(4);
    const value = this.view.getInt32(this.offset, false);
    this.offset += 4;
    return value;
  }

  readU64(): bigint {
    const hi = BigInt(this.readU32());
    const lo = BigInt(this.readU32());
    return (hi << 32n) | lo;
  }

  readI64(): bigint {
    const hi = Number(this.readU32());
    const lo = this.readU32();
    // Reconstruct via 64-bit unsigned then interpret as signed.
    const unsigned = (BigInt(hi) << 32n) | BigInt(lo);
    return BigInt.asIntN(64, unsigned);
  }

  readFixed(length: number): Uint8Array {
    this.ensure(length);
    const out = this.bytes.slice(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }

  readOpaque(): Uint8Array {
    const length = this.readU32();
    const data = this.readFixed(length);
    const padding = (4 - (length % 4)) % 4;
    if (padding > 0) {
      this.readFixed(padding);
    }
    return data;
  }

  readString(): string {
    return textDecoder.decode(this.readOpaque());
  }

  private ensure(length: number): void {
    if (this.offset + length > this.bytes.length) {
      throw new Error("Unexpected end of XDR payload.");
    }
  }
}

// ---------------------------------------------------------------------------
// ScVal model
// ---------------------------------------------------------------------------

export const SCVAL_TYPE = {
  BOOL: 0,
  VOID: 1,
  ERROR: 2,
  U32: 3,
  I32: 4,
  U64: 5,
  I64: 6,
  TIMEPOINT: 7,
  DURATION: 8,
  U128: 9,
  I128: 10,
  U256: 11,
  I256: 12,
  BYTES: 13,
  STRING: 14,
  SYMBOL: 15,
  VEC: 16,
  MAP: 17,
  ADDRESS: 18,
  CONTRACT_INSTANCE: 19,
  LEDGER_KEY_CONTRACT_INSTANCE: 20,
  LEDGER_KEY_NONCE: 21,
} as const;

export const SC_ADDRESS_TYPE = {
  ACCOUNT: 0,
  CONTRACT: 1,
  MUXED_ACCOUNT: 2,
  CLAIMABLE_BALANCE: 3,
  LIQUIDITY_POOL: 4,
} as const;

export type ScVal =
  | { type: "void" }
  | { type: "bool"; value: boolean }
  | { type: "u32"; value: number }
  | { type: "i32"; value: number }
  | { type: "u64"; value: bigint }
  | { type: "i64"; value: bigint }
  | { type: "u128"; value: bigint }
  | { type: "i128"; value: bigint }
  | { type: "bytes"; value: Uint8Array }
  | { type: "string"; value: string }
  | { type: "symbol"; value: string }
  | { type: "vec"; value: ScVal[] }
  | { type: "map"; value: Array<[ScVal, ScVal]> }
  | {
      type: "address";
      value: { type: "account" | "contract"; key: Uint8Array; raw?: Uint8Array };
    };

export function encodeScValBool(value: boolean): Uint8Array {
  return new XdrWriter()
    .writeU32(SCVAL_TYPE.BOOL)
    .writeU32(value ? 1 : 0)
    .toUint8Array();
}

export function encodeScValSymbol(symbol: string): Uint8Array {
  return new XdrWriter()
    .writeU32(SCVAL_TYPE.SYMBOL)
    .writeString(symbol)
    .toUint8Array();
}

export function encodeScValString(value: string): Uint8Array {
  return new XdrWriter()
    .writeU32(SCVAL_TYPE.STRING)
    .writeString(value)
    .toUint8Array();
}

export function encodeScValBytes(bytes: Uint8Array): Uint8Array {
  return new XdrWriter()
    .writeU32(SCVAL_TYPE.BYTES)
    .writeOpaque(bytes)
    .toUint8Array();
}

export function encodeScValVec(items: readonly Uint8Array[]): Uint8Array {
  const writer = new XdrWriter()
    .writeU32(SCVAL_TYPE.VEC)
    .writeU32(1) // optional vec present
    .writeU32(items.length);
  for (const item of items) {
    writer.writeBytes(item);
  }
  return writer.toUint8Array();
}

export function encodeScValAddress(address: string): Uint8Array {
  const decoded = decodeStrKey(address);
  const writer = new XdrWriter().writeU32(SCVAL_TYPE.ADDRESS);

  if (decoded.version === ACCOUNT_ID_VERSION) {
    writer.writeU32(SC_ADDRESS_TYPE.ACCOUNT);
    // AccountID -> PublicKey union discriminant: PUBLIC_KEY_TYPE_ED25519 = 0.
    writer.writeU32(0);
    writer.writeFixed(decoded.payload);
    return writer.toUint8Array();
  }

  if (decoded.version === CONTRACT_ID_VERSION) {
    writer.writeU32(SC_ADDRESS_TYPE.CONTRACT);
    writer.writeFixed(decoded.payload);
    return writer.toUint8Array();
  }

  throw new Error(
    "Unsupported address type. Expected a Stellar G-account or C-contract address.",
  );
}

export function encodeScValAddressBase64(address: string): string {
  return bytesToBase64(encodeScValAddress(address));
}

export function encodeScValSymbolBase64(symbol: string): string {
  return bytesToBase64(encodeScValSymbol(symbol));
}

export function encodeScValVecBase64(items: readonly Uint8Array[]): string {
  return bytesToBase64(encodeScValVec(items));
}

export function encodeScValBoolBase64(value: boolean): string {
  return bytesToBase64(encodeScValBool(value));
}

/**
 * Soroban `#[contracttype]` unit enums are encoded as a vector whose single
 * element is the variant name as an `ScVal::Symbol`, e.g.
 * `Role::Admin` -> `ScVal::Vec([ScVal::Symbol("Admin")])`.
 */
export function encodeRoleScVal(role: string): Uint8Array {
  return encodeScValVec([encodeScValSymbol(role)]);
}

export function encodeRoleScValBase64(role: string): string {
  return bytesToBase64(encodeRoleScVal(role));
}

export function encodeRolesScValBase64(roles: readonly string[]): string {
  return bytesToBase64(
    encodeScValVec(roles.map((role) => encodeRoleScVal(role))),
  );
}

export function decodeScValFromReader(reader: XdrReader): ScVal {
  const code = reader.readU32();
  switch (code) {
    case SCVAL_TYPE.BOOL:
      return { type: "bool", value: reader.readU32() !== 0 };
    case SCVAL_TYPE.VOID:
      return { type: "void" };
    case SCVAL_TYPE.ERROR: {
      // Skip ScError: type u32, plus optional uint32 contract code.
      const errorType = reader.readU32();
      if (errorType === 0) reader.readU32();
      return { type: "u32", value: errorType };
    }
    case SCVAL_TYPE.U32:
      return { type: "u32", value: reader.readU32() };
    case SCVAL_TYPE.I32:
      return { type: "i32", value: reader.readI32() };
    case SCVAL_TYPE.U64:
      return { type: "u64", value: reader.readU64() };
    case SCVAL_TYPE.I64:
      return { type: "i64", value: reader.readI64() };
    case SCVAL_TYPE.TIMEPOINT:
      return { type: "u64", value: reader.readU64() };
    case SCVAL_TYPE.DURATION:
      return { type: "u64", value: reader.readU64() };
    case SCVAL_TYPE.U128: {
      const hi = reader.readU64();
      const lo = reader.readU64();
      return { type: "u128", value: (hi << 64n) | lo };
    }
    case SCVAL_TYPE.I128: {
      const hi = reader.readI64();
      const lo = reader.readU64();
      return { type: "i128", value: (hi << 64n) | lo };
    }
    case SCVAL_TYPE.U256:
    case SCVAL_TYPE.I256: {
      // Skip 4 x 64-bit limbs.
      const limbs = [
        reader.readU64(),
        reader.readU64(),
        reader.readU64(),
        reader.readU64(),
      ];
      const value =
        (limbs[0] << 192n) |
        (limbs[1] << 128n) |
        (limbs[2] << 64n) |
        limbs[3];
      return { type: code === SCVAL_TYPE.U256 ? "u128" : "i128", value };
    }
    case SCVAL_TYPE.BYTES:
      return { type: "bytes", value: reader.readOpaque() };
    case SCVAL_TYPE.STRING:
      return { type: "string", value: reader.readString() };
    case SCVAL_TYPE.SYMBOL:
      return { type: "symbol", value: reader.readString() };
    case SCVAL_TYPE.VEC: {
      const present = reader.readU32();
      if (present === 0) return { type: "vec", value: [] };
      const length = reader.readU32();
      const items: ScVal[] = [];
      for (let i = 0; i < length; i += 1) {
        items.push(decodeScValFromReader(reader));
      }
      return { type: "vec", value: items };
    }
    case SCVAL_TYPE.MAP: {
      const present = reader.readU32();
      if (present === 0) return { type: "map", value: [] };
      const length = reader.readU32();
      const entries: Array<[ScVal, ScVal]> = [];
      for (let i = 0; i < length; i += 1) {
        entries.push([
          decodeScValFromReader(reader),
          decodeScValFromReader(reader),
        ]);
      }
      return { type: "map", value: entries };
    }
    case SCVAL_TYPE.ADDRESS: {
      const addressType = reader.readU32();
      if (addressType === SC_ADDRESS_TYPE.ACCOUNT) {
        // AccountID -> PublicKey union discriminant.
        const keyType = reader.readU32();
        if (keyType !== 0) {
          throw new Error(`Unsupported PublicKey type: ${keyType}`);
        }
        return {
          type: "address",
          value: { type: "account", key: reader.readFixed(32) },
        };
      }
      if (addressType === SC_ADDRESS_TYPE.CONTRACT) {
        return {
          type: "address",
          value: { type: "contract", key: reader.readFixed(32) },
        };
      }
      if (addressType === SC_ADDRESS_TYPE.MUXED_ACCOUNT) {
        // MuxedAccount: discriminant (ed25519 or muxed ed25519), optional id + key.
        const muxedType = reader.readU32();
        let key: Uint8Array;
        if (muxedType === 0x100) {
          reader.readU64();
          key = reader.readFixed(32);
        } else {
          key = reader.readFixed(32);
        }
        return { type: "address", value: { type: "account", key } };
      }
      throw new Error(`Unsupported SCAddress type: ${addressType}`);
    }
    case SCVAL_TYPE.CONTRACT_INSTANCE:
    case SCVAL_TYPE.LEDGER_KEY_CONTRACT_INSTANCE: {
      const executableType = reader.readU32();
      if (executableType === 0) {
        reader.readOpaque();
      } else {
        reader.readFixed(32);
      }
      return { type: "void" };
    }
    default:
      throw new Error(`Unsupported ScVal type code: ${code}`);
  }
}

export function decodeScVal(bytes: Uint8Array): ScVal {
  return decodeScValFromReader(new XdrReader(bytes));
}

export function decodeScValBase64(value: string): ScVal {
  return decodeScVal(base64ToBytes(value));
}

export function decodeScValBase64FromBytes(
  bytes: Uint8Array,
): ScVal {
  return decodeScVal(bytes);
}

export function addressFromScVal(value: ScVal): string | null {
  if (value.type !== "address") return null;
  if (value.value.type === "contract") {
    return bytesToContractAddress(value.value.key);
  }
  return bytesToAccountAddress(value.value.key);
}

export function roleFromScVal(value: ScVal): string | null {
  if (value.type === "symbol" || value.type === "string") {
    return value.value;
  }
  if (value.type === "vec" && value.value.length === 1) {
    const first = value.value[0];
    if (first.type === "symbol" || first.type === "string") {
      return first.value;
    }
  }
  return null;
}

export function rolesFromScVal(value: ScVal): string[] {
  if (value.type !== "vec") return [];
  return value.value
    .map((item) => roleFromScVal(item))
    .filter((role): role is string => role !== null);
}

export function boolFromScVal(value: ScVal): boolean {
  if (value.type !== "bool") {
    throw new Error("Expected ScVal::Bool.");
  }
  return value.value;
}

export function decodeAddressScValBase64(value: string): string | null {
  return addressFromScVal(decodeScValBase64(value));
}
