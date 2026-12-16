import type { Queryable } from '../database';

/**
 * The sign context: what the sync service hands a device together with a request to sign for Spark leaves, so that the
 * device can rebuild the refund transactions it signs instead of signing a hash it is given (docs/spark-spike.md,
 * section 6.3). The device trusts none of it: it reads the context strictly (`decodeWalletSparkSignContext` of
 * `@dfx.swiss/core`), builds each refund from these bytes and from data it checked itself, and signs only the hashes
 * it computed. A context that is false gives hashes no output accepts; a context that is missing or malformed makes
 * the device refuse. So nothing here is a security check: the proxy only has to hand over the leaf data as it is.
 *
 * The data of a leaf is its `TreeNode` as SDK 0.28.3 keeps it. For the wallet's own leaves (a send, a leaf swap) that
 * is the SDK's own storage, the table `brz_tree_leaves` of its Postgres tree store (`LeafStore`): the SDK's package
 * has no public call that answers a leaf's transactions.
 */

export type SignPurpose = 'send' | 'swap' | 'claim';

/** The longest leaf id the device's decoder reads (`WALLET_SPARK_SIGN_MAX_ID_LENGTH`); a UUID has 36 characters. */
export const MAX_LEAF_ID_LENGTH = 128;

const isLeafId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_LEAF_ID_LENGTH;

/** One leaf of a context, field for field what the device's decoder reads; hex is lower case. */
export type SignLeaf = {
  leafId: string;
  /** `TreeNode.node_tx`, raw. */
  nodeTx: string;
  /** `TreeNode.direct_tx`, raw; absent for a leaf without one. */
  directTx?: string;
  /** `TreeNode.refund_tx.input[0].sequence` as it is before the request. */
  refundSequence: number;
  /** `TreeNode.verifying_public_key`, 33 bytes. */
  verifyingKey: string;
};

export type SignContext = { purpose: SignPurpose; leaves: SignLeaf[] };

/** A context with the value of each leaf (output 0 of its node transaction), in the order of `context.leaves`. */
export type LeafContext = { context: SignContext; values: number[] };

/** The longest transaction a context carries, in bytes: the device reads at most 8192 hex characters. */
export const MAX_CONTEXT_TX_BYTES = 4096;

/** The refusal code of a request to sign for leaves whose data the sync service cannot hand over. */
export const SIGN_CONTEXT_REFUSAL = 'sign-context';

const HEX = /^(?:[0-9a-f]{2})*$/;
const TXID = /^[0-9a-f]{64}$/;
const PUBLIC_KEY = /^0[23][0-9a-f]{64}$/;
const U32_MAX = 0xffffffff;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const isU32 = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= U32_MAX;

/** The most inputs, outputs, or witness items of a transaction that is read: a count that fits one byte. */
const MAX_TX_ITEMS = 0xfc;

/** The bytes of lower-case hex text no longer than a whole transaction may be; undefined for anything else. */
function hexBytes(value: unknown): Buffer | undefined {
  return typeof value === 'string' && value.length <= 2 * MAX_CONTEXT_TX_BYTES && HEX.test(value)
    ? Buffer.from(value, 'hex')
    : undefined;
}

const isList = (value: unknown): value is unknown[] => Array.isArray(value) && value.length <= MAX_TX_ITEMS;

/** The length prefix of at most 65535 items or bytes; no count or length read here is larger. */
function compactSize(value: number): Buffer {
  if (value < 0xfd) {
    return Buffer.from([value]);
  }
  const out = Buffer.alloc(3);
  out[0] = 0xfd;
  out.writeUInt16LE(value, 1);
  return out;
}

function u32(value: number): Buffer {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
}

function varBytes(bytes: Buffer): Buffer {
  return Buffer.concat([compactSize(bytes.length), bytes]);
}

type TxInput = { outpoint: Buffer; script: Buffer; sequence: number; witness: Buffer[] };
type TxOutput = { value: bigint; script: Buffer };

function readInput(value: unknown): TxInput | undefined {
  if (!isRecord(value) || typeof value.previous_output !== 'string') {
    return undefined;
  }
  // `OutPoint` as text: the transaction id as it is displayed (byte-reversed), a colon, the output index.
  const [txid, vout, ...rest] = value.previous_output.split(':');
  const index = /^(?:0|[1-9][0-9]{0,9})$/.test(vout ?? '') ? Number(vout) : undefined;
  const script = hexBytes(value.script_sig);
  const witness = isList(value.witness) ? value.witness.map(hexBytes) : undefined;
  if (!TXID.test(txid) || rest.length > 0 || !isU32(index) || !script || !isU32(value.sequence)) {
    return undefined;
  }
  if (!witness || witness.some((item) => item === undefined)) {
    return undefined;
  }
  return {
    outpoint: Buffer.concat([Buffer.from(txid, 'hex').reverse(), u32(index)]),
    script,
    sequence: value.sequence,
    witness: witness as Buffer[],
  };
}

function readOutput(value: unknown): TxOutput | undefined {
  const script = isRecord(value) ? hexBytes(value.script_pubkey) : undefined;
  if (!isRecord(value) || !script || typeof value.value !== 'number' || !Number.isSafeInteger(value.value)) {
    return undefined;
  }
  return value.value < 0 ? undefined : { value: BigInt(value.value), script };
}

/**
 * The raw bytes of a transaction of a `TreeNode`, from the form SDK 0.28.3 stores it in: the JSON of `bitcoin` 0.32's
 * `Transaction` (`version`, `lock_time`, `input` with `previous_output` as `<txid>:<vout>`, `script_sig`, `sequence`
 * and `witness`, `output` with `value` in sats and `script_pubkey`; scripts and witness items as hex). The bytes are
 * the consensus serialization, with the witness when an input has one, as the device parses both; undefined for
 * anything of another shape, and for a transaction longer than the device reads (`MAX_CONTEXT_TX_BYTES`). Nothing is
 * corrected: a value the reader does not know makes the transaction unreadable.
 */
export function rawTransaction(tx: unknown): Buffer | undefined {
  if (!isRecord(tx) || !isList(tx.input) || !isList(tx.output)) {
    return undefined;
  }
  const { version, lock_time: lockTime } = tx;
  const inputs = tx.input.map(readInput);
  const outputs = tx.output.map(readOutput);
  if (typeof version !== 'number' || !Number.isInteger(version) || Math.abs(version) > 0x7fffffff) {
    return undefined;
  }
  if (!isU32(lockTime) || inputs.length === 0 || inputs.some((input) => !input) || outputs.some((output) => !output)) {
    return undefined;
  }
  const ins = inputs as TxInput[];
  const outs = outputs as TxOutput[];
  const segwit = ins.some((input) => input.witness.length > 0);
  const head = Buffer.alloc(4);
  head.writeInt32LE(version);
  const value = (output: TxOutput) => {
    const out = Buffer.alloc(8);
    out.writeBigUInt64LE(output.value);
    return out;
  };
  const raw = Buffer.concat([
    head,
    ...(segwit ? [Buffer.from([0, 1])] : []),
    compactSize(ins.length),
    ...ins.flatMap((input) => [input.outpoint, varBytes(input.script), u32(input.sequence)]),
    compactSize(outs.length),
    ...outs.flatMap((output) => [value(output), varBytes(output.script)]),
    ...(segwit ? ins.flatMap((input) => [compactSize(input.witness.length), ...input.witness.map(varBytes)]) : []),
    u32(lockTime),
  ]);
  return raw.length <= MAX_CONTEXT_TX_BYTES ? raw : undefined;
}

/** The value of output 0 of a stored transaction, in sats; read only after `rawTransaction` accepted it. */
function firstOutputValue(tx: unknown): number | undefined {
  const output = (tx as { output: { value: number }[] }).output[0];
  return output?.value;
}

/**
 * The context entry of one leaf from its `TreeNode` as the SDK stores it, with the value of the leaf; undefined when
 * the node is not of the stored shape or lacks a field the device needs (a leaf without a refund transaction has no
 * sequence to count from). The id must be the one asked for: a row is never handed over under another leaf's name.
 */
export function signLeaf(leafId: string, node: unknown): { leaf: SignLeaf; value: number } | undefined {
  if (!isLeafId(leafId) || !isRecord(node) || node.id !== leafId) {
    return undefined;
  }
  const nodeTx = rawTransaction(node.node_tx);
  const hasDirect = node.direct_tx !== null && node.direct_tx !== undefined;
  const directTx = hasDirect ? rawTransaction(node.direct_tx) : undefined;
  const refund = isRecord(node.refund_tx) && Array.isArray(node.refund_tx.input) ? node.refund_tx.input[0] : undefined;
  const refundSequence = isRecord(refund) ? refund.sequence : undefined;
  const verifyingKey = node.verifying_public_key;
  if (!nodeTx || (hasDirect && !directTx) || !isU32(refundSequence)) {
    return undefined;
  }
  const value = firstOutputValue(node.node_tx);
  if (typeof verifyingKey !== 'string' || !PUBLIC_KEY.test(verifyingKey) || value === undefined) {
    return undefined;
  }
  return {
    leaf: {
      leafId,
      nodeTx: nodeTx.toString('hex'),
      ...(directTx ? { directTx: directTx.toString('hex') } : {}),
      refundSequence,
      verifyingKey,
    },
    value,
  };
}

/** The most leaves of one context: the leaf cap of a sign request (`MAX_SIGN_LEAVES` of the sign bridge). */
export const MAX_CONTEXT_LEAVES = 48;

/**
 * The context of the leaves `leafIds` for `purpose`, from their stored nodes: exactly these leaves, each once, in
 * this order. Undefined when there is none to hand over: no leaf or more than the cap, a leaf twice, or a leaf
 * without a readable node among `nodes`.
 */
export function leafContext(
  purpose: SignPurpose,
  leafIds: readonly string[],
  nodes: ReadonlyMap<string, unknown>,
): LeafContext | undefined {
  if (leafIds.length === 0 || leafIds.length > MAX_CONTEXT_LEAVES || new Set(leafIds).size !== leafIds.length) {
    return undefined;
  }
  const leaves: SignLeaf[] = [];
  const values: number[] = [];
  for (const leafId of leafIds) {
    const entry = signLeaf(leafId, nodes.get(leafId));
    if (!entry) {
      return undefined;
    }
    leaves.push(entry.leaf);
    values.push(entry.value);
  }
  return { context: { purpose, leaves }, values };
}

const TX_HEX = /^(?:[0-9a-f]{2})+$/;
const isTxHex = (value: unknown) =>
  typeof value === 'string' && value.length <= 2 * MAX_CONTEXT_TX_BYTES && TX_HEX.test(value);

/** True for an entry in exactly the form of `SignLeaf` for the leaf `leafId`: its fields, their forms, nothing else. */
function isSignLeaf(leafId: string, leaf: unknown): leaf is SignLeaf {
  if (!isLeafId(leafId) || !isRecord(leaf) || leaf.leafId !== leafId) {
    return false;
  }
  const { nodeTx, directTx, refundSequence, verifyingKey, ...rest } = leaf;
  const direct = !Object.prototype.hasOwnProperty.call(leaf, 'directTx') || isTxHex(directTx);
  return (
    Object.keys(rest).join() === 'leafId' &&
    isTxHex(nodeTx) &&
    direct &&
    isU32(refundSequence) &&
    typeof verifyingKey === 'string' &&
    PUBLIC_KEY.test(verifyingKey)
  );
}

/**
 * The context (purpose `claim`) of the leaves `leafIds` a claim brings to the wallet, from the entries a source of
 * pending transfers answered (`claim-leaves.ts`): exactly these leaves, each once, in this order. Undefined when
 * there is none to hand over: no leaf or more than the cap, a leaf twice, or a leaf without an entry in the form the
 * device reads.
 */
export function claimContext(
  leafIds: readonly string[],
  leaves: ReadonlyMap<string, unknown>,
): SignContext | undefined {
  if (leafIds.length === 0 || leafIds.length > MAX_CONTEXT_LEAVES || new Set(leafIds).size !== leafIds.length) {
    return undefined;
  }
  const entries = leafIds.map((leafId) => leaves.get(leafId));
  return entries.every((leaf, index) => isSignLeaf(leafIds[index], leaf))
    ? { purpose: 'claim', leaves: entries as SignLeaf[] }
    : undefined;
}

/** The id of an SDK `ExternalTreeNodeId` (`{ id }`), or undefined. */
function nodeId(value: unknown): string | undefined {
  const id = isRecord(value) ? value.id : undefined;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

/**
 * The leaves a `prepareTransfer` request names (SDK `ExternalPrepareTransferRequest`): of each leaf the id its
 * signing key is derived from, which is the id the device looks the leaf up by. Undefined when the request names no
 * list of leaves, or a leaf whose signing key is derived from another id than its node's.
 */
export function transferLeafIds(request: unknown): string[] | undefined {
  const leaves = isRecord(request) ? request.leaves : undefined;
  if (!Array.isArray(leaves)) {
    return undefined;
  }
  const ids: string[] = [];
  for (const leaf of leaves as unknown[]) {
    const id = isRecord(leaf) ? nodeId(leaf.nodeId) : undefined;
    const key = isRecord(leaf) && isRecord(leaf.signingKey) ? nodeId(leaf.signingKey.derivedFrom) : undefined;
    if (id === undefined || key !== id) {
      return undefined;
    }
    ids.push(id);
  }
  return ids;
}

/** The leaves a `prepareClaim` request names (SDK `ExternalPrepareClaimRequest`): `nodeId` of each; else undefined. */
export function claimLeafIds(request: unknown): string[] | undefined {
  const leaves = isRecord(request) ? request.leaves : undefined;
  if (!Array.isArray(leaves)) {
    return undefined;
  }
  const ids = (leaves as unknown[]).map((leaf) => (isRecord(leaf) ? nodeId(leaf.nodeId) : undefined));
  return ids.every((id) => id !== undefined) ? (ids as string[]) : undefined;
}

/**
 * Most a leaf swap with the service provider may give away per confirmed send, in sats: the bound of the device
 * (`SPARK_SWAP_MAX_SATS` of `@dfx.swiss/wallet`). The device enforces it; the sync service only does not ask for a
 * swap the device will refuse.
 */
export const SWAP_MAX_SATS = 1_000_000;

/** The error codes of a send whose leaf swap the device would refuse. */
export const SWAP_CAP_CODE = 'swap-cap';
export const SWAP_NOT_MINIMAL_CODE = 'swap-not-minimal';

/**
 * Why the device would refuse a leaf swap of leaves worth `values` inside a send of `totalSats` (amount and fee), or
 * undefined: more than `SWAP_MAX_SATS` together (`swap-cap`), or a leaf the total does not need, that is, without the
 * smallest leaf the others still reach the total (`swap-not-minimal`). The same two rules as `checkSparkSwapValue` of
 * the device, in its order.
 */
export function swapRefusal(values: readonly number[], totalSats: number): string | undefined {
  const sum = values.reduce((total, value) => total + value, 0);
  if (sum > SWAP_MAX_SATS) {
    return SWAP_CAP_CODE;
  }
  return sum - Math.min(...values) >= totalSats ? SWAP_NOT_MINIMAL_CODE : undefined;
}

/**
 * The positions of the leaves to swap: of leaves worth `values`, a set that still reaches `totalSats` and holds no
 * leaf the total does not need. The SDK picks the leaves of a swap in the order of its store until they reach the
 * total, which often includes small leaves the larger ones make unnecessary; the smallest are dropped here as long as
 * the rest reaches the total. The positions come back in their order.
 */
export function minimalSwapLeaves(values: readonly number[], totalSats: number): number[] {
  // Smallest first; among equal values the later one first, so the result does not depend on the sort's stability.
  const order = values.map((_, index) => index).sort((a, b) => values[a] - values[b] || b - a);
  let sum = values.reduce((total, value) => total + value, 0);
  while (order.length > 1 && sum - values[order[0]] >= totalSats) {
    sum -= values[order[0]];
    order.shift();
  }
  return order.sort((a, b) => a - b);
}

/** Where the sync service reads the nodes of a wallet's own leaves. */
export interface LeafStore {
  /** The stored `TreeNode` of each of the leaves `leafIds` of the wallet `identityPublicKey` that is stored, by id. */
  nodes(identityPublicKey: string, leafIds: readonly string[]): Promise<Map<string, unknown>>;
}

/**
 * The leaves of SDK 0.28.3's Postgres tree store: `brz_tree_leaves`, one row per leaf and tenant, the tenant being
 * the wallet's identity key as bytes, with the serialized `TreeNode` in `data` (the SDK's `postgres-tree-store`). The
 * table is the SDK's own storage, not an interface: an SDK update can change it, the reader then finds no readable
 * node, and no context is handed over. It is only read.
 */
export class PostgresLeafStore implements LeafStore {
  constructor(private readonly storage: Queryable) {}

  async nodes(identityPublicKey: string, leafIds: readonly string[]): Promise<Map<string, unknown>> {
    const rows = await this.storage.query<{ id: string; data: unknown }>(
      `SELECT "id", "data" FROM "brz_tree_leaves" WHERE "user_id" = $1 AND "id" = ANY($2::text[])`,
      [Buffer.from(identityPublicKey, 'hex'), [...leafIds]],
    );
    return new Map(rows.map((row) => [row.id, row.data]));
  }
}
