// F053.19 — give the platform's application fee back, and list a clinic's charges for
// reconciliation. Requested by clinic-admin #96171 (F015.6 money chain, FDAA + HOW webshops).
import { describe, it, expect, vi } from "vitest";
import { listConnectCharges, refundApplicationFee, type Stripe } from "../src/index.js";

function feeStripe(o: { createError?: unknown; fee?: Partial<Stripe.ApplicationFee> } = {}) {
  const createRefund = vi.fn(async (id: string, params?: Stripe.ApplicationFeeCreateRefundParams, _opts?: Stripe.RequestOptions) => {
    if (o.createError) throw o.createError;
    return { id: "fr_1", object: "fee_refund", fee: id, amount: params?.amount ?? 1250 };
  });
  const retrieve = vi.fn(async (id: string, _params?: unknown, _opts?: Stripe.RequestOptions) => ({ id, amount: 1250, amount_refunded: 1250, refunded: true, ...o.fee }));
  return { stripe: { applicationFees: { createRefund, retrieve } } as unknown as Stripe, createRefund, retrieve };
}

describe("refundApplicationFee", () => {
  it("refunds the fee ON THE PLATFORM (no stripeAccount), with the idempotency key", async () => {
    const { stripe, createRefund } = feeStripe();
    const r = await refundApplicationFee(stripe, { applicationFeeId: "fee_1", amountOre: 600, idempotencyKey: "fee-refund:o1:1" });
    expect(r).toMatchObject({ status: "refunded", refund: { id: "fr_1", amount: 600 } });
    const [id, params, opts] = createRefund.mock.calls[0]!;
    expect(id).toBe("fee_1");
    expect(params).toEqual({ amount: 600 });
    expect(opts).toEqual({ idempotencyKey: "fee-refund:o1:1" });
    expect(opts).not.toHaveProperty("stripeAccount");
  });

  it("without amountOre it refunds the whole fee (no amount sent)", async () => {
    const { stripe, createRefund } = feeStripe();
    await refundApplicationFee(stripe, { applicationFeeId: "fee_1", idempotencyKey: "k" });
    expect(createRefund.mock.calls[0]![1]).toEqual({});
  });

  it("a fee that is already fully refunded is an answer, not an error — read back from the fee", async () => {
    const { stripe, retrieve } = feeStripe({ createError: Object.assign(new Error("already refunded"), { type: "StripeInvalidRequestError" }) });
    const r = await refundApplicationFee(stripe, { applicationFeeId: "fee_1", idempotencyKey: "k" });
    expect(r.status).toBe("already_refunded");
    expect(retrieve).toHaveBeenCalledWith("fee_1");
  });

  it("any other refusal is thrown — a fee that is NOT fully refunded does not become «already»", async () => {
    const err = Object.assign(new Error("amount too large"), { type: "StripeInvalidRequestError" });
    const { stripe } = feeStripe({ createError: err, fee: { refunded: false, amount_refunded: 0 } });
    await expect(refundApplicationFee(stripe, { applicationFeeId: "fee_1", idempotencyKey: "k" })).rejects.toBe(err);
  });

  it("refuses bad input before any Stripe call, naming the field", async () => {
    const { stripe, createRefund } = feeStripe();
    const bad: Array<[Record<string, unknown>, RegExp]> = [
      [{ applicationFeeId: "ch_1", idempotencyKey: "k" }, /applicationFeeId/],
      [{ applicationFeeId: "fee_1", idempotencyKey: " " }, /idempotencyKey/],
      [{ applicationFeeId: "fee_1" }, /idempotencyKey/],
      [{ applicationFeeId: "fee_1", idempotencyKey: "k", amountOre: 0 }, /amountOre/],
      [{ applicationFeeId: "fee_1", idempotencyKey: "k", amountOre: 1.5 }, /amountOre/],
    ];
    for (const [p, re] of bad) await expect(refundApplicationFee(stripe, p as never)).rejects.toThrow(re);
    expect(createRefund).not.toHaveBeenCalled();
  });
});

function charge(id: string, extra: Record<string, unknown> = {}) {
  return { id, amount: 10000, amount_refunded: 0, status: "succeeded", captured: true, amount_captured: 10000, created: 1_797_000_000, metadata: {}, payment_intent: null, ...extra };
}

function chargesStripe(pages: unknown[][]) {
  const calls: Array<{ params: Stripe.ChargeListParams; opts?: Stripe.RequestOptions }> = [];
  const list = vi.fn((params: Stripe.ChargeListParams, opts?: Stripe.RequestOptions) => {
    calls.push({ params, opts });
    // The SDK's list promise: autoPagingEach walks every page.
    return {
      autoPagingEach: async (fn: (c: unknown) => unknown) => {
        for (const page of pages) for (const c of page) await fn(c);
      },
    };
  });
  return { stripe: { charges: { list } } as unknown as Stripe, list, calls };
}

describe("listConnectCharges", () => {
  it("lists ON the connected account, in the window, every page, with the PaymentIntent expanded", async () => {
    const pages = [
      [charge("ch_1", { payment_intent: { id: "pi_1", metadata: { kind: "shop" } }, metadata: { kind: "ignored" } })],
      [charge("ch_2", { payment_intent: "pi_2", metadata: { kind: "gift" }, status: "failed", captured: false, amount_captured: 0, amount_refunded: 0 }), charge("ch_3", { amount_refunded: 10000 })],
    ];
    const { stripe, calls } = chargesStripe(pages);
    const rows = await listConnectCharges(stripe, { account: "acct_clinic", from: new Date("2026-12-01T00:00:00Z"), to: 1_798_000_000 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.opts).toEqual({ stripeAccount: "acct_clinic" });
    expect(calls[0]!.params).toEqual({ created: { gte: 1_796_083_200, lt: 1_798_000_000 }, limit: 100, expand: ["data.payment_intent"] });
    expect(rows).toEqual([
      { paymentIntentId: "pi_1", chargeId: "ch_1", amount: 10000, amountRefunded: 0, status: "succeeded", captured: true, amountCaptured: 10000, created: 1_797_000_000, kind: "shop" },
      { paymentIntentId: "pi_2", chargeId: "ch_2", amount: 10000, amountRefunded: 0, status: "failed", captured: false, amountCaptured: 0, created: 1_797_000_000, kind: "gift" },
      { paymentIntentId: null, chargeId: "ch_3", amount: 10000, amountRefunded: 10000, status: "succeeded", captured: true, amountCaptured: 10000, created: 1_797_000_000, kind: null },
    ]);
  });

  it("the kind comes from the PaymentIntent first, then from the charge", async () => {
    const { stripe } = chargesStripe([[
      charge("ch_1", { payment_intent: { id: "pi_1", metadata: { kind: "shop" } }, metadata: { kind: "ignored" } }),
      charge("ch_2", { payment_intent: "pi_2", metadata: { kind: "gift" } }),
    ]]);
    const rows = await listConnectCharges(stripe, { account: "acct_clinic", from: 1, to: 2 });
    expect(rows.map((r) => r.kind)).toEqual(["shop", "gift"]);
  });

  it("refuses a non-acct_ id and an empty window before any Stripe call", async () => {
    const { stripe, list } = chargesStripe([]);
    await expect(listConnectCharges(stripe, { account: "cus_1", from: 1, to: 2 })).rejects.toThrow(/account/);
    await expect(listConnectCharges(stripe, { account: "acct_1", from: 5, to: 5 })).rejects.toThrow(/from/);
    await expect(listConnectCharges(stripe, { account: "acct_1", from: new Date("x"), to: 5 })).rejects.toThrow(/from/);
    expect(list).not.toHaveBeenCalled();
  });
});
