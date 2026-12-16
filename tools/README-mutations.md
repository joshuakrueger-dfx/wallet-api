# Mutation run of the Spark proxy signer rules

`tools/mutate.mjs` checks that the unit tests of the Spark sync (`test/sync/spark`, part of `npm test`) hold each rule
of the proxy signer and of the sign contexts ([docs/sync-service.md](../docs/sync-service.md), "Sign policy of the
proxy signer"): it applies one plausible wrong variant of a rule at a time, runs those tests, and reports whether a test
fails.

`tools/mutations-p.json` lists the variants, each with the rule it breaks:

- `sign-bridge.ts` (P01 to P48): the plain-data copy, bytes, the identity proof and LNURL messages, the calls the device
  never signs, the login challenge, the claim message, the memory of a claim whose answer was too large (413), the
  leaf cap, the sign context of a swap and a claim, the recognition of a renewal and its context, `adaptorV2`, and the
  derivation path of the Breez digest signers;
- `sign-context.ts` (C01 to C29): leaf ids, the raw transactions, the leaf, claim and renewal contexts, the leaves a
  request names, the swap cap and the minimal set, the kind of a renewal and its parent, and the reads of the leaf
  store;
- `spark-wallets.ts` (W01 to W10): the states of a confirmed swap (changed, incomplete, interrupted), the package value,
  the swap cap and the minimal set before the confirmation, and that a renewal refusal ends no claim;
- `login-challenge.ts` (L01 to L03) and `claim-payload.ts` (K01 to K03): the checks the proxy signer forwards a login
  challenge and a claim message by.

## Run

From the root of the repository, after `npm ci`:

```bash
node tools/mutate.mjs tools/mutations-p.json
```

Options: `--out <file>` writes the results as JSON, `--tree <dir>` runs in another checkout, and ids after the file run
only those mutations (`node tools/mutate.mjs tools/mutations-p.json P03 C17`). The runner first checks that the
unchanged tests pass and restores every file it changed. It takes about seven minutes on eight cores.

Expected: `killed 93 / 93`, exit code 0. A mutation whose text is no longer found exactly once is reported `invalid` and
must be rewritten for the changed code; a `survived` mutation needs a test that fails on it. A variant is written so
that it still compiles: a test that fails because a suite no longer compiles kills nothing.
