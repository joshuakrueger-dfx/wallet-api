import {
  BOLT11_DEFAULT_EXPIRY_SECONDS,
  BOLT11_MAX_EXPIRY_SECONDS,
  Bolt11Invoice,
  bolt11AmountSats,
  bolt11ExpiresAt,
  decodeBolt11,
} from '../../src/spark/bolt11';
import {
  BOLT11_INVOICE,
  BOLT11_SPEC,
  BOLT11_SPEC_INVALID,
  BOLT11_SPEC_NO_SECRET,
  BOLT11_TIMESTAMP,
  bech32String,
  bolt11Invoice,
  expiryField,
  numberWords,
} from './bolt11.fixtures';

const SPEC_TIMESTAMP = 1496314658;

function decoded(invoice: string): Bolt11Invoice {
  const result = decodeBolt11(invoice);
  if (!result) {
    throw new Error(`not decoded: ${invoice}`);
  }
  return result;
}

describe('the BOLT11 decoder on the examples of the specification', () => {
  it('reads an invoice without an amount, with the default expiry', () => {
    const invoice = decoded(BOLT11_SPEC.donation);
    expect(invoice).toEqual({
      invoice: BOLT11_SPEC.donation,
      prefix: 'lnbc',
      amountMsat: null,
      timestamp: SPEC_TIMESTAMP,
      expirySeconds: 3600,
    });
    expect(BOLT11_DEFAULT_EXPIRY_SECONDS).toBe(3600);
    expect(bolt11AmountSats(invoice)).toBeNull();
    expect(bolt11ExpiresAt(invoice).toISOString()).toBe('2017-06-01T11:57:38.000Z');
  });

  it('reads the amount in micro-bitcoin and the expiry field', () => {
    const invoice = decoded(BOLT11_SPEC.coffee);
    expect(invoice).toMatchObject({ amountMsat: 250_000_000n, timestamp: SPEC_TIMESTAMP, expirySeconds: 60 });
    expect(bolt11AmountSats(invoice)).toBe(250_000);
    expect(bolt11ExpiresAt(invoice).getTime()).toBe((SPEC_TIMESTAMP + 60) * 1000);
  });

  it('reads the amount in milli-bitcoin, on mainnet and on testnet', () => {
    expect(decoded(BOLT11_SPEC.hashed)).toMatchObject({ prefix: 'lnbc', amountMsat: 2_000_000_000n });
    expect(decoded(BOLT11_SPEC.testnet)).toMatchObject({ prefix: 'lntb', amountMsat: 2_000_000_000n });
    expect(bolt11AmountSats(decoded(BOLT11_SPEC.hashed))).toBe(2_000_000);
  });

  it('reads an amount in pico-bitcoin and rounds what is no whole sat up', () => {
    const invoice = decoded(BOLT11_SPEC.pico);
    expect(invoice).toMatchObject({ amountMsat: 967_878_534n, timestamp: 1572468703, expirySeconds: 604_800 });
    // 967878.534 sats: 967879 sats cover it, 967878 would not.
    expect(bolt11AmountSats(invoice)).toBe(967_879);
  });

  it('skips the fields it does not read', () => {
    expect(decoded(BOLT11_SPEC.ignoredFields)).toMatchObject({ amountMsat: 2_500_000_000n, expirySeconds: 3600 });
  });

  it.each(Object.entries(BOLT11_SPEC_INVALID))('refuses the invalid example %s', (_name, invoice) => {
    expect(decodeBolt11(invoice)).toBeUndefined();
  });

  it('reads an invoice whose form is whole and leaves its content to the SDK', () => {
    expect(decoded(BOLT11_SPEC_NO_SECRET)).toMatchObject({ prefix: 'lnbc', amountMsat: 2_000_000_000n });
  });
});

describe('the BOLT11 decoder', () => {
  it('reads the shortest invoice: a timestamp and a signature', () => {
    expect(decoded(bolt11Invoice())).toEqual({
      invoice: bolt11Invoice(),
      prefix: 'lnbc',
      amountMsat: 1_000_000n,
      timestamp: BOLT11_TIMESTAMP,
      expirySeconds: 3600,
    });
    expect(decoded(BOLT11_INVOICE).prefix).toBe('lnbc');
  });

  it.each([
    ['lnbc1', 100_000_000_000n, 100_000_000],
    ['lnbc21000000', 2_100_000_000_000_000_000n, 2_100_000_000_000_000],
    ['lnbc3m', 300_000_000n, 300_000],
    ['lnbc5u', 500_000n, 500],
    ['lnbc10n', 1000n, 1],
    ['lnbc15n', 1500n, 2],
    ['lnbc1n', 100n, 1],
    ['lnbc10p', 1n, 1],
    ['lnbc10000p', 1000n, 1],
    ['lnbc10010p', 1001n, 2],
  ])('reads the amount of %s', (hrp, msat, sats) => {
    const invoice = decoded(bolt11Invoice({ hrp }));
    expect(invoice.amountMsat).toBe(msat);
    expect(bolt11AmountSats(invoice)).toBe(sats);
  });

  it.each([
    ['a zero amount', 'lnbc0u'],
    ['a leading zero', 'lnbc01u'],
    ['an unknown multiplier', 'lnbc10x'],
    ['a multiplier without an amount', 'lnbcu'],
    ['a tenth of a millisatoshi', 'lnbc1p'],
    ['more than all bitcoin', 'lnbc21000001'],
    ['more than all bitcoin in milli-bitcoin', 'lnbc21000000001m'],
    ['an unknown network', 'lnxy10u'],
    ['no network', 'ln10u'],
    ['text before the prefix', 'xlnbc10u'],
  ])('refuses %s', (_label, hrp) => {
    expect(decodeBolt11(bolt11Invoice({ hrp }))).toBeUndefined();
  });

  it.each([
    ['lnbc', 'lnbc'],
    ['lntb', 'lntb'],
    ['lntbs', 'lntbs'],
    ['lnbcrt', 'lnbcrt'],
    ['lnbcrt10u', 'lnbcrt'],
    ['lntbs10u', 'lntbs'],
  ])('reads the network prefix of %s', (hrp, prefix) => {
    expect(decoded(bolt11Invoice({ hrp })).prefix).toBe(prefix);
  });

  it('reads the first expiry field, in any length', () => {
    expect(decoded(bolt11Invoice({ fields: [expiryField(60, 2)] })).expirySeconds).toBe(60);
    expect(decoded(bolt11Invoice({ fields: [expiryField(604_800)] })).expirySeconds).toBe(604_800);
    expect(decoded(bolt11Invoice({ fields: [expiryField(0, 0)] })).expirySeconds).toBe(0);
    expect(decoded(bolt11Invoice({ fields: [expiryField(0, 1)] })).expirySeconds).toBe(0);
    expect(decoded(bolt11Invoice({ fields: [expiryField(90), expiryField(30)] })).expirySeconds).toBe(90);
    const around = [{ tag: 'd', words: [1, 2, 3] }, expiryField(120), { tag: 'p', words: numberWords(7, 52) }];
    expect(decoded(bolt11Invoice({ fields: around })).expirySeconds).toBe(120);
    expect(decoded(bolt11Invoice({ fields: [{ tag: 'd', words: [] }] })).expirySeconds).toBe(3600);
  });

  it('holds an expiry no date can carry at 100 years', () => {
    const invoice = decoded(bolt11Invoice({ fields: [{ tag: 'x', words: Array.from({ length: 30 }, () => 31) }] }));
    expect(invoice.expirySeconds).toBe(BOLT11_MAX_EXPIRY_SECONDS);
    expect(BOLT11_MAX_EXPIRY_SECONDS).toBe(3_153_600_000);
    expect(Number.isNaN(bolt11ExpiresAt(invoice).getTime())).toBe(false);
    const largest = decoded(bolt11Invoice({ timestamp: 2 ** 35 - 1, fields: [expiryField(2 ** 34, 7)] }));
    // The latest time an invoice can expire: the largest timestamp and the longest expiry.
    expect(bolt11ExpiresAt(largest).getTime()).toBe((2 ** 35 - 1 + 3_153_600_000) * 1000);
    expect(bolt11ExpiresAt(largest).toISOString()).toBe('3158-10-02T03:46:07.000Z');
  });

  it.each([
    ['a field header cut after the tag', [6]],
    ['a field header cut after one length word', [6, 0]],
    ['a field longer than the data that is left', [6, 0, 2, 1]],
    ['a field far longer than the data', [13, 31, 31]],
  ])('refuses %s', (_label, raw) => {
    expect(decodeBolt11(bolt11Invoice({ raw }))).toBeUndefined();
  });

  it('refuses data that is no list of tagged fields, a short signature and a bech32m checksum', () => {
    // 200 words of a pattern: bech32 with a valid checksum, but the words after the timestamp are no tagged fields.
    expect(decodeBolt11(bech32String('lnbc', 200))).toBeUndefined();
    expect(decodeBolt11(bolt11Invoice({ signatureWords: 103 }))).toBeUndefined();
    expect(decodeBolt11(bech32String('lnbc10u', 111, 0x2bc830a3))).toBeUndefined();
    expect(decodeBolt11(`${BOLT11_INVOICE.slice(0, 20)}b${BOLT11_INVOICE.slice(21)}`)).toBeUndefined();
    expect(decodeBolt11('')).toBeUndefined();
    expect(decodeBolt11('1')).toBeUndefined();
    expect(decodeBolt11('lnbc')).toBeUndefined();
  });

  it('reads lower case only: the caller folds an upper-case invoice', () => {
    expect(decodeBolt11(BOLT11_SPEC.coffee.toUpperCase())).toBeUndefined();
  });
});
