/** Leaves as SDK 0.28.3 stores and names them, built field by field for the tests. */

/** The verifying key of the fixture leaves. */
export const VERIFYING_KEY = `02${'cd'.repeat(32)}`;

/** The transaction id a fixture transaction spends from, as it is displayed. */
export const PARENT_TXID = `${'00'.repeat(31)}ab`;

/** A taproot output script. */
export const TAPROOT_SCRIPT = `5120${'ef'.repeat(32)}`;

/** A stored transaction (the JSON of `bitcoin` 0.32's `Transaction`) with one input and one output of `value` sats. */
export function storedTx(value: number, sequence = 0, witness: string[] = []) {
  return {
    version: 3,
    lock_time: 0,
    input: [{ previous_output: `${PARENT_TXID}:1`, script_sig: '', sequence, witness }],
    output: [{ value, script_pubkey: TAPROOT_SCRIPT }],
  };
}

/** The raw bytes of `storedTx(value, sequence)` without a witness, as hex. */
export function rawTx(value: number, sequence = 0): string {
  const amount = Buffer.alloc(8);
  amount.writeBigUInt64LE(BigInt(value));
  const sequenceBytes = Buffer.alloc(4);
  sequenceBytes.writeUInt32LE(sequence);
  return [
    '03000000',
    '01',
    `ab${'00'.repeat(31)}`,
    '01000000',
    '00',
    sequenceBytes.toString('hex'),
    '01',
    amount.toString('hex'),
    '22',
    TAPROOT_SCRIPT,
    '00000000',
  ].join('');
}

/** The sequence of the fixture leaves' refund transactions. */
export const REFUND_SEQUENCE = 2000;

/** The stored `TreeNode` of a leaf worth `value` sats, without a direct transaction. */
export function storedNode(id: string, value: number) {
  return {
    id,
    tree_id: 'tree',
    value,
    node_tx: storedTx(value),
    refund_tx: storedTx(value, REFUND_SEQUENCE),
    direct_tx: null,
    verifying_public_key: VERIFYING_KEY,
    status: 'Available',
  };
}

/** The context entry the sync service hands over for `storedNode(id, value)`. */
export function contextLeaf(id: string, value: number) {
  return { leafId: id, nodeTx: rawTx(value), refundSequence: REFUND_SEQUENCE, verifyingKey: VERIFYING_KEY };
}

/** A leaf as a `prepareTransfer` request names it; a `prepareClaim` request reads the same `nodeId`. */
export function requestLeaf(id: string) {
  return { nodeId: { id }, newLeafId: { id: `${id}-new` }, signingKey: { derivedFrom: { id } } };
}

/** A leaf store over leaves and their values: `nodes` answers the stored node of every leaf it knows. */
export function fakeLeaves(values: Map<string, number>) {
  return {
    nodes: jest.fn(
      async (_identity: string, leafIds: readonly string[]) =>
        new Map<string, unknown>(
          leafIds.filter((id) => values.has(id)).map((id) => [id, storedNode(id, values.get(id) as number)]),
        ),
    ),
  };
}
