# Own Lightning address of the passkey wallet

**This document is a reconstruction.** The original plan of the own Lightning address (steps L1 to L6, task #1219) is
lost: it is on no branch of this repository or its fork. The steps below are rebuilt from the code of this stack (Spark
endpoints, sync service, LNURL lookups), the owner's scope for the wallet (Lightning inside the existing passkey wallet,
logic in wallet-api, BTC only) and the source of the Breez SDK Spark `0.28.3`, the version the sync service pins. Where
the original may have decided otherwise, the owner decides again (section 6).

## 1. What a Lightning address needs

A Lightning address `name@domain` is LNURL-pay (LUD-06, LUD-16): a payer's wallet asks
`https://domain/.well-known/lnurlp/name` for the payment parameters (min and max amount, metadata), then asks the
callback for an invoice of the amount it chose, and pays that BOLT11 invoice. So **someone must answer with a fresh
invoice at any time, also while the receiver's device is off.**

## 2. How the Breez SDK Spark `0.28.3` does it

- The SDK has `register_lightning_address`, `check_lightning_address_available`, `get_lightning_address` and
  `delete_lightning_address`, all signed with the wallet's identity key and sent to an LNURL server of the domain set in
  the SDK configuration (`lnurl_domain`). One address per wallet and domain; a deleted username stays reserved for that
  wallet.
- The SDK's own LNURL server (`crates/breez-sdk/lnurl` of the SDK repository) stores username and identity public key,
  serves `/.well-known/lnurlp/<username>` and its invoice callback, and **creates the invoices itself, without the
  receiver**: `create_lightning_invoice(amount, DescriptionHash(metadata), InvoicePreimage::FromSigner,
Some(receiver_identity_pubkey), expiry, …)` of its own Spark wallet. The server's signer makes the preimage and splits
  it into encrypted shares for the Spark operators; the SSP (`request_lightning_receive` with
  `receiver_identity_pubkey`) returns an invoice whose payment ends as a Spark transfer **to the receiver's identity**.
  The receiver claims that transfer the next time it is online.
- Its README states the trust model: the receiver trusts that the LNURL server and the SSP do not collude by sharing the
  preimage, and trusts the LNURL server not to return invoices that are not directed to the receiver at all.

**Offline receive: yes, but only through a server that makes the preimage.** A Spark invoice whose preimage the
device makes (`prepareLightningReceive` of the device's signer, as `POST /v1/wallet/spark/receive` does today) needs the
device online at the moment the payer asks for the invoice. LNURL-pay asks per payment and per amount, so a pool of
invoices made in advance does not fit (the amount and the description hash are part of each invoice). The SDK's third
mode, `InvoicePreimage::Hodl(payment_hash)`, leaves the preimage with the receiver, which must then be online to settle:
no offline receive either.

## 3. What that means with the proxy-signer design

The device holds the keys; the sync service runs the SDK with a proxy signer that asks the device for every signature
(docs/sync-service.md, "Spark"). For the Lightning address:

- **Online-only mode:** the sync service answers the invoice callback by asking the device's signer for the preimage
  shares (the existing receive job). No new trust: the preimage is made on the device, as for any receive. It works only
  while the device's session is live; otherwise the callback answers an LNURL error ("receiver offline"). The SDK's receive cannot make the invoice this needs
  (section 7).
- **Offline mode:** the sync service holds a Spark wallet key of its own (an "invoice wallet", as the SDK's LNURL server
  does) and creates invoices for the receiver's identity public key. Payments arrive while the device is off and are
  claimed by the device at its next session (the existing claim job). This adds a trust boundary (section 4).

The address is bound to the account's Spark identity: it is claimed only by an account with a stored Spark address
(whose identity the device proved, `PUT /v1/wallet/addresses`), and the identity public key is stored with the address,
so the invoice wallet issues invoices for that identity only.

## 4. Trust boundary: what a dishonest sync service (or invoice wallet) could do

In offline mode, whoever runs the invoice wallet:

1. **issues invoices it controls**: it can answer a payer with an invoice for another receiver (its own identity), and
   the payer's money goes there. Neither the payer nor the device can tell from the invoice: a Spark invoice names the
   SSP's node, not the receiver. The device can only detect it afterwards, by comparing what the address served
   (`lightning_address_invoice`, written by the sync service) with the transfers it received, and that record is
   written by the same party.
2. **knows every preimage**: together with the SSP it could settle a payment without the transfer to the receiver (the
   collusion the SDK's README names).
3. **sees** every payment to the address (amount, time, payer comment), as any LNURL server does.

It cannot spend the receiver's balance, sign for the receiver, or redirect payments the device itself receives (the
device makes their preimages and checks every receive, packages/wallet README, "Receiving").

In online-only mode point 2 goes away (the device makes every preimage), but points 1 and 3 stay: the payer asks the
LNURL routes, not the device, so a dishonest sync service can still answer with an invoice of its own instead of the one
the device made. No mode of a Lightning address protects the payer of the address against the party that answers it;
it protects the receiver's balance.

**Conservative default: offline mode off** (no invoice wallet key exists) until the owner accepts this boundary in
writing; online-only first.

## 5. Plan L1 to L6 (reconstruction)

| Step | Repo                      | What                                                                                                                                                                                                                                                                                                                                               | State on this stack                                                                             |
| ---- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| L1   | wallet-api                | Storage and own routes: table `lightning_address`, `GET`, `PUT` (claim) and `POST …/release` of `/v1/wallet/lightning-address`, bound to the account's stored Spark identity, behind the feature `lightningAddress`                                                                                                                                | **built** (branch `feat/spark-lightning-address-storage`)                                       |
| L2   | wallet-api                | Public LNURL-pay routes on the domain of the deployment (`WALLET_LIGHTNING_ADDRESS_DOMAIN`, L-a; the deployment maps `/.well-known/lnurlp/:username` to `/v1/wallet/lnurlp/:username`): the pay request from the database, and the invoice callback, which checks the amount and answers `receiver offline` while the device's session is not live | **built** (branch `feat/spark-lightning-address-lnurl`); the callback makes no invoice until L3 |
| L3   | wallet-api sync           | The invoice of an address payment, made with the device's preimage while its session is live (online-only)                                                                                                                                                                                                                                         | **blocked**, section 7                                                                          |
| L4   | wallet-api sync, packages | Payments to the address: claimed at the next session, listed with the address (`lnurl_receive_metadata.lightning_address`), in the merged history                                                                                                                                                                                                  | open                                                                                            |
| L5   | packages, app             | Settings row and receive: claim, show, copy and share, release; the existing screens only                                                                                                                                                                                                                                                          | open                                                                                            |
| L6   | services                  | Full-Stack test with the local Spark operators and SSP: claim, pay from a second wallet while the device is off (offline mode) or on (online-only), claim, history; switch-on criteria                                                                                                                                                             | open                                                                                            |

## 6. Product questions for the owner (with the default in force until decided)

Every default is one value of `LIGHTNING_ADDRESS_DEFAULTS` (`src/lightning-address/lightning-address-defaults.ts`), so
the owner's answer is a change there.

| Key | Question                                                          | Default on this stack                                                                                                                                            |
| --- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L-a | Domain of the address (`name@dfx.swiss`, `name@pay.dfx.swiss`, …) | none in code: the deployment's `WALLET_LIGHTNING_ADDRESS_DOMAIN`; without it no address and no LNURL answer                                                      |
| L-b | Username rules (characters, length, case, reserved names)         | `^[a-z0-9]{3,32}$`, a short reserved list (`admin`, `api`, `dfx`, `help`, `info`, `pay`, `root`, `security`, `support`, `wallet`); stricter than any likely rule |
| L-c | Uniqueness                                                        | one active address per account; a username belongs to one account for ever                                                                                       |
| L-d | Change and release                                                | no direct change: release, then claim a new one; a released username stays reserved for its account                                                              |
| L-e | Offline behaviour                                                 | online-only (`receiver offline` while the device's session is not live); offline mode off (section 4)                                                            |
| L-f | Amount limits                                                     | 1 sat to 1,000,000 sats, whole sats only                                                                                                                         |
| L-g | Payer comments (LUD-12), Nostr zaps, LUD-21 verify                | not offered                                                                                                                                                      |
| L-h | Description the payer sees                                        | `Pay to <address>`                                                                                                                                               |

Not a default but a rule: self-hosted in wallet-api and its sync service (only the sync service talks to LNURL and Spark
servers); an account with a stored Spark address only may claim; no address is assigned automatically.

## 7. L3 is blocked by the SDK's receive

A Lightning address must answer with an invoice whose description hash is the SHA-256 of the metadata it announced
(LUD-06; payers verify it). The Breez SDK's receive (`receivePayment` with `bolt11Invoice`) takes a `description` and
always makes a memo invoice: `crates/breez-sdk/core/src/sdk/payments/receive.rs` passes
`InvoiceDescription::Memo(description)` to `create_lightning_invoice`, in `0.28.3` and every release up to `0.32.0`;
the JavaScript type `ReceivePaymentMethod` has no description hash. Only the SDK's lower crate (`spark-wallet`,
`InvoiceDescription::DescriptionHash`) can make such an invoice, which the SDK's own LNURL server uses. So the sync
service cannot make an address invoice with the device's preimage through the SDK it runs. Ways out, each a decision:

1. a small Rust component in the sync container that calls `spark-wallet` with the device's signer through the
   existing proxy signer (online-only, no new trust; the most work);
2. a change of the SDK upstream (a description hash on `bolt11Invoice`), then the sync service as planned;
3. the SDK's own LNURL server for the domain, which makes the preimage itself (offline mode, the trust of section 4).

Until one is chosen, the callback answers `Payments to this Lightning address are not available yet` while the
device's session is live, and `receiver offline` while it is not. A payer with a DFX wallet sees which: wallet-api's
lookup answers exactly these two reasons as `notAvailableYet` and `receiverOffline` (`LIGHTNING_ADDRESS_LNURL_REASONS`
in `lightning-address-defaults.ts`, the one place both sides read them), not as `refused` (Full-Stack test stage 3,
case 3). Any other LNURL error stays `refused`.
