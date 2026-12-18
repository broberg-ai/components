// F053.17 — pay in the page: a DIRECT-charge PaymentIntent created on the connected account.
// Requested by clinic-admin #92708; owner 18 Dec 2026: FDAA + HOW webshops, Payment Element.
import { describe, it, expect, vi } from "vitest";
import { cancelConnectPaymentIntent, createConnectPaymentIntent, type Stripe } from "../src/index.js";

function mockStripe() {
  const create = vi.fn(async (params: Stripe.PaymentIntentCreateParams, _opts?: Stripe.RequestOptions) => ({ id: "pi_1", client_secret: "pi_1_secret_x", ...params }));
  const cancel = vi.fn(async (id: string, _params?: unknown, _opts?: Stripe.RequestOptions) => ({ id, status: "canceled" }));
  return { stripe: { paymentIntents: { create, cancel } } as unknown as Stripe, create, cancel };
}
const base = { account: "acct_clinic", amount: 49900, currency: "dkk", applicationFeeAmount: 1250 };

describe("createConnectPaymentIntent", () => {
  it("creates ON the connected account with the fee, automatic payment methods, no Connect routing", async () => {
    const { stripe, create } = mockStripe();
    const pi = await createConnectPaymentIntent(stripe, { ...base, metadata: { kind: "shop", orderId: "o1" }, receiptEmail: "a@b.dk", description: "Ordre o1" });
    expect(pi.client_secret).toBe("pi_1_secret_x");
    const [params, opts] = create.mock.calls[0]!;
    expect(opts).toEqual({ stripeAccount: "acct_clinic" });
    expect(params).toEqual({
      amount: 49900,
      currency: "dkk",
      application_fee_amount: 1250,
      metadata: { kind: "shop", orderId: "o1" },
      receipt_email: "a@b.dk",
      description: "Ordre o1",
      automatic_payment_methods: { enabled: true },
    });
    expect(params).not.toHaveProperty("on_behalf_of");
    expect(params).not.toHaveProperty("transfer_data");
  });

  it("idempotencyKey rides as a request option; paymentMethodTypes replaces automatic payment methods", async () => {
    const { stripe, create } = mockStripe();
    await createConnectPaymentIntent(stripe, { ...base, idempotencyKey: "order:o1", paymentMethodTypes: ["card", "mobilepay"] });
    const [params, opts] = create.mock.calls[0]!;
    expect(opts).toEqual({ stripeAccount: "acct_clinic", idempotencyKey: "order:o1" });
    expect(params.payment_method_types).toEqual(["card", "mobilepay"]);
    expect(params).not.toHaveProperty("automatic_payment_methods");
  });

  it("a fee of 0 is a decision and is sent as 0", async () => {
    const { stripe, create } = mockStripe();
    await createConnectPaymentIntent(stripe, { ...base, applicationFeeAmount: 0 });
    expect(create.mock.calls[0]![0].application_fee_amount).toBe(0);
  });

  const refusals: Array<[string, Record<string, unknown>, RegExp]> = [
    ["no fee", { applicationFeeAmount: undefined }, /applicationFeeAmount/],
    ["fee above amount", { applicationFeeAmount: 50000 }, /applicationFeeAmount/],
    ["fractional amount", { amount: 499.5 }, /amount/],
    ["negative fee", { applicationFeeAmount: -1 }, /applicationFeeAmount/],
    ["not an account id", { account: "cus_1" }, /account/],
    ["blank idempotency key", { idempotencyKey: "  " }, /idempotencyKey/],
    ["no currency", { currency: "" }, /currency/],
  ];
  for (const [name, patch, field] of refusals) {
    it(`refuses ${name} — names the field and never calls Stripe`, async () => {
      const { stripe, create } = mockStripe();
      await expect(createConnectPaymentIntent(stripe, { ...base, ...patch } as never)).rejects.toThrow(field);
      expect(create).not.toHaveBeenCalled();
    });
  }
});

describe("cancelConnectPaymentIntent", () => {
  it("cancels on the connected account", async () => {
    const { stripe, cancel } = mockStripe();
    await cancelConnectPaymentIntent(stripe, { paymentIntent: "pi_1", account: "acct_clinic" });
    expect(cancel).toHaveBeenCalledWith("pi_1", {}, { stripeAccount: "acct_clinic" });
  });
  it("refuses a non-account id", async () => {
    const { stripe, cancel } = mockStripe();
    await expect(cancelConnectPaymentIntent(stripe, { paymentIntent: "pi_1", account: "x" })).rejects.toThrow(/account/);
    expect(cancel).not.toHaveBeenCalled();
  });
});
