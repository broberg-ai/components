// F053.21 — reserve the card at order, charge it when the goods are ready.
// Requested by clinic-admin #99788; owner's order on the Decision Board, 22 Dec 2026.
import { describe, expect, it, vi } from "vitest";
import { captureConnectPaymentIntent, createConnectPaymentIntent, listConnectCharges, type Stripe } from "../src/index.js";

function mockStripe(captureError?: unknown) {
  const create = vi.fn(async (params: Stripe.PaymentIntentCreateParams, _opts?: Stripe.RequestOptions) => ({ id: "pi_1", ...params }));
  const capture = vi.fn(async (id: string, _params?: unknown, _opts?: Stripe.RequestOptions) => {
    if (captureError) throw captureError;
    return { id, status: "succeeded" };
  });
  return { stripe: { paymentIntents: { create, capture } } as unknown as Stripe, create, capture };
}
const base = { account: "acct_clinic", amount: 49900, currency: "dkk", applicationFeeAmount: 1250 };

describe("createConnectPaymentIntent captureMethod", () => {
  it("manual reserves: capture_method manual is sent, everything else as before", async () => {
    const { stripe, create } = mockStripe();
    await createConnectPaymentIntent(stripe, { ...base, captureMethod: "manual", idempotencyKey: "order:o1" });
    expect(create.mock.calls[0]).toEqual([
      { amount: 49900, currency: "dkk", application_fee_amount: 1250, capture_method: "manual", automatic_payment_methods: { enabled: true } },
      { stripeAccount: "acct_clinic", idempotencyKey: "order:o1" },
    ]);
  });

  it("omitted and automatic send no capture_method — the same request as 0.9.0", async () => {
    for (const extra of [{}, { captureMethod: "automatic" as const }]) {
      const { stripe, create } = mockStripe();
      await createConnectPaymentIntent(stripe, { ...base, ...extra });
      expect(create.mock.calls[0]![0]).toEqual({ amount: 49900, currency: "dkk", application_fee_amount: 1250, automatic_payment_methods: { enabled: true } });
    }
  });

  it("refuses any other value before Stripe — a typo must not charge the customer at once", async () => {
    for (const captureMethod of ["Manual", "", "automatic_async", null]) {
      const { stripe, create } = mockStripe();
      await expect(createConnectPaymentIntent(stripe, { ...base, captureMethod } as never)).rejects.toThrow(/captureMethod/);
      expect(create).not.toHaveBeenCalled();
    }
  });
});

describe("captureConnectPaymentIntent", () => {
  const ok = { account: "acct_clinic", paymentIntent: "pi_1", idempotencyKey: "capture:o1" };

  it("captures everything ON the connected account, with the idempotency key", async () => {
    const { stripe, capture } = mockStripe();
    const pi = await captureConnectPaymentIntent(stripe, ok);
    expect(pi.status).toBe("succeeded");
    expect(capture.mock.calls).toEqual([["pi_1", {}, { stripeAccount: "acct_clinic", idempotencyKey: "capture:o1" }]]);
  });

  it("the key travels with the capture — a retry after a lost answer is the same request", async () => {
    const { stripe, capture } = mockStripe();
    await captureConnectPaymentIntent(stripe, ok);
    expect(capture.mock.calls[0]?.[2]).toHaveProperty("idempotencyKey", "capture:o1");
  });

  const refusals: Array<[string, Record<string, unknown>, RegExp]> = [
    ["no key", { idempotencyKey: undefined }, /idempotencyKey/],
    ["a blank key", { idempotencyKey: "  " }, /idempotencyKey/],
    ["a non-account id", { account: "cus_1" }, /account/],
    ["a charge id", { paymentIntent: "ch_1" }, /paymentIntent/],
    ["a client secret", { paymentIntent: "pi_1_secret_x" }, /paymentIntent/],
  ];
  for (const [name, patch, field] of refusals) {
    it(`refuses ${name} — names the field and never calls Stripe`, async () => {
      const { stripe, capture } = mockStripe();
      await expect(captureConnectPaymentIntent(stripe, { ...ok, ...patch } as never)).rejects.toThrow(field);
      expect(capture).not.toHaveBeenCalled();
    });
  }

  it("Stripe's own refusal (reservation expired) is thrown unchanged — never reported as paid", async () => {
    const err = Object.assign(new Error("status of canceled"), { code: "payment_intent_unexpected_state" });
    await expect(captureConnectPaymentIntent(mockStripe(err).stripe, ok)).rejects.toBe(err);
  });
});

describe("listConnectCharges tells a reservation from a payment", () => {
  it("reserved, charged and released all say «succeeded» in Stripe — captured and amountCaptured do not", async () => {
    const c = (id: string, x: object) => ({ id, amount: 10000, amount_refunded: 0, status: "succeeded", created: 1_797_000_000, metadata: {}, payment_intent: null, ...x });
    const all = [
      c("ch_reserved", { captured: false, amount_captured: 0 }),
      c("ch_charged", { captured: true, amount_captured: 10000 }),
      c("ch_released", { captured: false, amount_captured: 0, amount_refunded: 10000 }),
    ];
    const stripe = { charges: { list: () => ({ autoPagingEach: async (fn: (x: unknown) => unknown) => { for (const x of all) await fn(x); } }) } } as unknown as Stripe;
    const rows = await listConnectCharges(stripe, { account: "acct_clinic", from: 1, to: 2 });
    expect(rows.map((r) => [r.chargeId, r.status, r.captured, r.amountCaptured])).toEqual([
      ["ch_reserved", "succeeded", false, 0],
      ["ch_charged", "succeeded", true, 10000],
      ["ch_released", "succeeded", false, 0],
    ]);
  });
});
