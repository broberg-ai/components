/**
 * @broberg/stripe — the fleet's one Stripe chokepoint.
 *
 * Four primitives extracted from sanneandersen-site's proven live Connect
 * marketplace, so no @broberg/* app re-rolls raw `new Stripe()`, raw
 * `constructEvent`, or raw destination-charges (the exact drift the reuse-first
 * house rule exists to kill):
 *
 *  - `createStripeClient()`        — a pinned-apiVersion client factory that
 *                                    DARK-SHIPS: no key → inert, never throws.
 *  - `createFeeCalculator(config)` — the platform-fee MATHS (values injected by
 *                                    the consumer; they are app-specific).
 *  - `buildConnectCheckout()`      — a Connect destination-charge Checkout-Session
 *                                    builder (application_fee + on_behalf_of +
 *                                    transfer_data + metadata.kind).
 *  - `buildCheckout()`             — the same, for a sale where the PLATFORM sells
 *                                    (no Connect fields at all; F053.16).
 *  - `createStripeWebhookHandler()`— a raw-body webhook factory (constructEvent +
 *                                    dispatch-by-event.type to consumer handlers).
 *
 * The `/next` subpath adds a Web-standard Request/Response route factory.
 *
 * The package owns the SHAPE only. Fee values, the connected-account id,
 * fulfillment per `kind`, and price-ID resolution all stay app-side.
 */
import Stripe from "stripe";

/**
 * Pinned Stripe API version — one date for the whole fleet, so every consumer
 * speaks the same wire regardless of when they installed. Matches sanneandersen.
 */
export const STRIPE_API_VERSION = "2026-04-22.dahlia" as const;

/** Injectable constructor — the real `Stripe` by default; a fake in tests. */
export type StripeConstructor = new (key: string, config?: Record<string, unknown>) => Stripe;

export interface CreateStripeClientOptions {
  /** Defaults to `process.env.STRIPE_SECRET_KEY`. */
  secretKey?: string;
  /** Defaults to {@link STRIPE_API_VERSION}. */
  apiVersion?: string;
  /** Extra Stripe config merged into the constructor call (e.g. `maxNetworkRetries`). */
  config?: Record<string, unknown>;
  /** Override the constructor (tests / advanced). */
  stripeCtor?: StripeConstructor;
}

export interface StripeClient {
  /** False when no secret key is configured (dark-ship) — `stripe` is null. */
  enabled: boolean;
  stripe: Stripe | null;
  /** True when the key is a `sk_test_…` key. */
  isTestMode: boolean;
}

/**
 * Build a Stripe client with the fleet-pinned apiVersion. DARK-SHIP: with no
 * secret key it returns `{ enabled:false, stripe:null }` and never constructs,
 * so an app that hasn't set `STRIPE_SECRET_KEY` boots fine (no half-wired
 * payments surface in prod).
 */
export function createStripeClient(opts: CreateStripeClientOptions = {}): StripeClient {
  const secretKey = opts.secretKey ?? process.env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    return { enabled: false, stripe: null, isTestMode: false };
  }
  const Ctor = opts.stripeCtor ?? (Stripe as unknown as StripeConstructor);
  const apiVersion = opts.apiVersion ?? STRIPE_API_VERSION;
  const stripe = new Ctor(secretKey, { apiVersion, ...opts.config });
  return { enabled: true, stripe, isTestMode: secretKey.startsWith("sk_test_") };
}

// ── Fee calculator ──────────────────────────────────────────────────────────

/** Map of a payment `type` → its platform-fee percent. Values are app-specific. */
export type FeeConfig = Record<string, number>;

export interface FeeCalculator {
  /** Application fee in øre for `amountØre` of the given `type` (integer-rounded). */
  calculateApplicationFee(amountØre: number, type: string): number;
  /** The configured percent for `type`, or undefined if none. */
  percentFor(type: string): number | undefined;
}

/**
 * The platform-fee MATHS. The package owns rounding + the calc shape; the
 * consumer injects the percentages (they are business numbers that stay in the
 * consuming app, one source, never hardcoded across the fleet).
 */
export function createFeeCalculator(config: FeeConfig): FeeCalculator {
  return {
    percentFor: (type) => config[type],
    calculateApplicationFee(amountØre, type) {
      const pct = config[type];
      if (pct == null) {
        console.warn(
          `[@broberg/stripe] no fee configured for type "${type}" — application fee = 0`,
        );
        return 0;
      }
      return Math.round((amountØre * pct) / 100);
    },
  };
}

// ── Connect checkout builder ────────────────────────────────────────────────

export interface ConnectCheckoutParams {
  mode: "payment" | "subscription";
  lineItems: Stripe.Checkout.SessionCreateParams.LineItem[];
  /**
   * Connected account id. `destination` charge: routed there via on_behalf_of +
   * transfer_data. `direct` charge: the session is CREATED on this account.
   */
  destination: string;
  /**
   * F053.14 — who carries the charge. `destination` (default, unchanged): the
   * platform charges and transfers, so the PLATFORM pays Stripe's fee. `direct`:
   * the charge lives on the connected account, which pays the fee; the
   * application fee is still taken. Under `direct`, `customer` must be a customer
   * ON THE CONNECTED ACCOUNT — customer ids are per account, and Stripe refuses a
   * platform customer ("No such customer").
   */
  chargeType?: "destination" | "direct";
  successUrl: string;
  cancelUrl: string;
  /** Session metadata — include the `kind` routing-signal (booking/shop/…). */
  metadata?: Stripe.MetadataParam;
  /** payment mode: flat application fee in øre. */
  applicationFeeAmount?: number;
  /** subscription mode: application fee as a percent (Connect uses a percent, not a flat fee). */
  applicationFeePercent?: number;
  customer?: string;
  customerEmail?: string;
  clientReferenceId?: string;
  /**
   * payment mode: extra PaymentIntent fields (`description`, `receipt_email`, a
   * RICHER `metadata` than the session, …). Deep-merged INTO payment_intent_data;
   * the Connect invariants (`on_behalf_of`, `transfer_data`) and the fee always
   * win over anything set here. PaymentIntent metadata comes ONLY from here — the
   * session `metadata` is NOT auto-copied onto the PaymentIntent (so a route that
   * wants no PI metadata simply omits this).
   */
  paymentIntentData?: Partial<Stripe.Checkout.SessionCreateParams.PaymentIntentData>;
  /**
   * subscription mode: extra Subscription fields (`description`, own `metadata`,
   * …). Merged INTO subscription_data; `on_behalf_of`, `transfer_data` and the
   * fee percent always win. Subscription metadata comes ONLY from here.
   */
  subscriptionData?: Partial<Stripe.Checkout.SessionCreateParams.SubscriptionData>;
  /** Escape hatch for any other TOP-LEVEL Checkout Session param (not PI/sub — use the fields above for those). */
  extra?: Partial<Stripe.Checkout.SessionCreateParams>;
}

/**
 * Build a Connect destination-charge Checkout Session. In `payment` mode the
 * Connect params land under `payment_intent_data`; in `subscription` mode under
 * `subscription_data` (with `application_fee_percent`). Returns the created
 * session — the consumer redirects to `session.url` (hosted Checkout).
 *
 * The consumer owns the rest of the PaymentIntent/Subscription shape via
 * `paymentIntentData` / `subscriptionData` (description, receipt_email, a richer
 * metadata than the session, …); those are merged in FIRST and the Connect
 * invariants — `on_behalf_of`, `transfer_data.destination` and the fee — are
 * applied AFTER so they always win. Session `metadata` is NEVER auto-copied onto
 * the PaymentIntent/Subscription (a route that wants none simply omits it there).
 */
export async function buildConnectCheckout(
  stripe: Stripe,
  params: ConnectCheckoutParams,
): Promise<Stripe.Checkout.Session> {
  const base: Stripe.Checkout.SessionCreateParams = {
    mode: params.mode,
    line_items: params.lineItems,
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    ...(params.metadata ? { metadata: params.metadata } : {}),
    ...(params.customer ? { customer: params.customer } : {}),
    ...(params.customerEmail ? { customer_email: params.customerEmail } : {}),
    ...(params.clientReferenceId ? { client_reference_id: params.clientReferenceId } : {}),
    ...params.extra,
  };

  if (params.chargeType === "direct") {
    // No Connect routing: the session is created ON the connected account, which
    // then pays Stripe's fee. The platform's cut stays as the application fee.
    if (params.mode === "payment") {
      base.payment_intent_data = {
        ...params.paymentIntentData,
        ...(params.applicationFeeAmount != null
          ? { application_fee_amount: params.applicationFeeAmount }
          : {}),
      };
    } else {
      base.subscription_data = {
        ...params.subscriptionData,
        ...(params.applicationFeePercent != null
          ? { application_fee_percent: params.applicationFeePercent }
          : {}),
      };
    }
    return stripe.checkout.sessions.create(base, { stripeAccount: params.destination });
  }

  if (params.mode === "payment") {
    base.payment_intent_data = {
      ...params.paymentIntentData, // consumer fields (description, receipt_email, own metadata)
      on_behalf_of: params.destination, // Connect invariants ALWAYS win
      transfer_data: { destination: params.destination },
      ...(params.applicationFeeAmount != null
        ? { application_fee_amount: params.applicationFeeAmount }
        : {}),
    };
  } else {
    base.subscription_data = {
      ...params.subscriptionData,
      on_behalf_of: params.destination,
      transfer_data: { destination: params.destination },
      ...(params.applicationFeePercent != null
        ? { application_fee_percent: params.applicationFeePercent }
        : {}),
    };
  }

  return stripe.checkout.sessions.create(base);
}

// ── Platform checkout builder (F053.16) ─────────────────────────────────────

/** Connect fields that have no place in a sale where the PLATFORM is the seller. */
const CONNECT_FIELDS = ["on_behalf_of", "transfer_data", "application_fee_amount", "application_fee_percent"] as const;

export interface CheckoutParams {
  mode: "payment" | "subscription";
  /** `price` (a Price id) or `price_data` (an inline amount) per line. */
  lineItems: Stripe.Checkout.SessionCreateParams.LineItem[];
  successUrl: string;
  cancelUrl: string;
  /** Session metadata — include the `kind` routing-signal, exactly as for buildConnectCheckout. */
  metadata?: Stripe.MetadataParam;
  customer?: string;
  customerEmail?: string;
  clientReferenceId?: string;
  /** payment mode: extra PaymentIntent fields (description, receipt_email, own metadata). No Connect fields. */
  paymentIntentData?: Partial<Stripe.Checkout.SessionCreateParams.PaymentIntentData>;
  /** subscription mode: extra Subscription fields. No Connect fields. */
  subscriptionData?: Partial<Stripe.Checkout.SessionCreateParams.SubscriptionData>;
  /** Sent as Stripe's `Idempotency-Key` request option: a retried request creates no second session. */
  idempotencyKey?: string;
  /** Escape hatch for any other TOP-LEVEL Checkout Session param. */
  extra?: Partial<Stripe.Checkout.SessionCreateParams>;
}

/**
 * F053.16 — a Checkout Session where the PLATFORM itself sells (e.g. jam's AI
 * credits): no connected account, no transfer, no application fee. Same
 * `metadata.kind` contract as {@link buildConnectCheckout}, so one webhook routes
 * both. A Connect field anywhere in the params is refused rather than sent —
 * a sale that should be Connect belongs in buildConnectCheckout.
 */
export async function buildCheckout(
  stripe: Stripe,
  params: CheckoutParams,
): Promise<Stripe.Checkout.Session> {
  if (params.idempotencyKey !== undefined && params.idempotencyKey.trim() === "") {
    throw new Error("@broberg/stripe: idempotencyKey is empty — omit it or give a real key");
  }

  const base: Stripe.Checkout.SessionCreateParams = {
    mode: params.mode,
    line_items: params.lineItems,
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    ...(params.metadata ? { metadata: params.metadata } : {}),
    ...(params.customer ? { customer: params.customer } : {}),
    ...(params.customerEmail ? { customer_email: params.customerEmail } : {}),
    ...(params.clientReferenceId ? { client_reference_id: params.clientReferenceId } : {}),
    ...params.extra,
  };
  if (params.mode === "payment" && params.paymentIntentData) base.payment_intent_data = { ...params.paymentIntentData };
  if (params.mode === "subscription" && params.subscriptionData) base.subscription_data = { ...params.subscriptionData };

  // Checked on what would be SENT, so no route around it (extra.payment_intent_data included).
  for (const [where, obj] of [
    ["session", base],
    ["payment_intent_data", base.payment_intent_data],
    ["subscription_data", base.subscription_data],
  ] as const) {
    for (const f of CONNECT_FIELDS) {
      if (obj && f in obj) throw new Error(`@broberg/stripe: buildCheckout refuses Connect field ${where}.${f} — use buildConnectCheckout`);
    }
  }

  return params.idempotencyKey !== undefined
    ? stripe.checkout.sessions.create(base, { idempotencyKey: params.idempotencyKey })
    : stripe.checkout.sessions.create(base);
}

// ── Webhook handler factory ─────────────────────────────────────────────────

export type StripeEventHandler = (event: Stripe.Event) => void | Promise<void>;

export interface WebhookHandlerConfig {
  stripe: Stripe;
  /**
   * `STRIPE_WEBHOOK_SECRET`. When absent, see `allowUnverifiedInDev`. A LIST when
   * one route serves several endpoints (the platform endpoint and the Connect
   * endpoint each have their own `whsec_`): the first that verifies wins.
   */
  secret?: string | string[];
  /**
   * F053.14 — connected accounts this route may act for. An event whose
   * `event.account` is set and NOT listed is never dispatched: the answer is
   * `ok:false` with status 200 (it is genuinely signed, so a retry changes
   * nothing). Events without `event.account` are the platform's own and pass as
   * before. Omitted: no account check (unchanged).
   */
  allowedAccounts?: string[];
  /** Map of `event.type` → handler. Unlisted types are acked (200) via `onUnhandled`. */
  handlers: Record<string, StripeEventHandler>;
  onUnhandled?: (event: Stripe.Event) => void | Promise<void>;
  /**
   * Dev only: when no `secret` is set, parse the body WITHOUT signature
   * verification (with a loud warn). Never enable in prod.
   */
  allowUnverifiedInDev?: boolean;
}

export interface WebhookResult {
  ok: boolean;
  /** HTTP status the route should return to Stripe. */
  status: number;
  event?: Stripe.Event;
  error?: string;
}

export type StripeWebhookHandler = (
  rawBody: string | Buffer,
  signature: string | null,
) => Promise<WebhookResult>;

/**
 * Verify + dispatch a Stripe webhook. Preserves the raw-body invariant
 * (`constructEventAsync` is fed the exact bytes, never a re-serialized object) and
 * ACKs unhandled event types with 200 so Stripe doesn't retry them. A bad
 * signature is a 400; a throwing handler is a 500 (Stripe retries).
 */
export function createStripeWebhookHandler(config: WebhookHandlerConfig): StripeWebhookHandler {
  return async (rawBody, signature) => {
    let event: Stripe.Event;

    const secrets = config.secret == null ? [] : Array.isArray(config.secret) ? config.secret : [config.secret];
    if (secrets.length > 0) {
      if (!signature) {
        return { ok: false, status: 400, error: "missing stripe-signature header" };
      }
      let verified: Stripe.Event | null = null;
      let lastError: unknown = null;
      for (const secret of secrets) {
        try {
          // Async on purpose (F053.15): under Bun/edge stripe loads its worker build,
          // whose SubtleCryptoProvider refuses the sync constructEvent outright.
          verified = await config.stripe.webhooks.constructEventAsync(rawBody, signature, secret);
          break;
        } catch (err) {
          lastError = err;
        }
      }
      if (!verified) {
        return {
          ok: false,
          status: 400,
          error: lastError instanceof Error ? lastError.message : "signature verification failed",
        };
      }
      event = verified;
    } else if (config.allowUnverifiedInDev) {
      console.warn(
        "[@broberg/stripe] STRIPE_WEBHOOK_SECRET unset — parsing webhook WITHOUT signature verification (dev only)",
      );
      try {
        const text = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
        event = JSON.parse(text) as Stripe.Event;
      } catch {
        return { ok: false, status: 400, error: "invalid JSON body" };
      }
    } else {
      return { ok: false, status: 400, error: "webhook secret not configured" };
    }

    if (config.allowedAccounts && event.account != null && !config.allowedAccounts.includes(event.account)) {
      return { ok: false, status: 200, event, error: `event.account ${event.account} is not in allowedAccounts` };
    }

    try {
      const handler = config.handlers[event.type];
      if (handler) {
        await handler(event);
      } else if (config.onUnhandled) {
        await config.onUnhandled(event);
      }
      return { ok: true, status: 200, event };
    } catch (err) {
      return {
        ok: false,
        status: 500,
        event,
        error: err instanceof Error ? err.message : "webhook handler error",
      };
    }
  };
}

// ── Direct-charge refund (F053.14) ──────────────────────────────────────────

export interface DirectRefundParams {
  /** PaymentIntent id on the connected account. */
  paymentIntent: string;
  /** The connected account the charge lives on. */
  account: string;
  /** Partial refund in the smallest unit; omit for a full refund. */
  amount?: number;
  /**
   * REQUIRED (F053.20). Derive it from the domain — same order + same state + same amount = same
   * key — so a retry after a lost Stripe answer returns the first refund instead of refunding twice.
   */
  idempotencyKey: string;
}

/**
 * Refund a DIRECT charge. It lives on the connected account, so the call is
 * made there (`{ stripeAccount }`), and the platform's application fee is
 * refunded with it. There is no transfer to reverse — `reverse_transfer` is a
 * destination-charge concept. Any other call on a direct charge (retrieve, …)
 * takes the same request option: `stripe.paymentIntents.retrieve(id, {}, { stripeAccount })`.
 */
export async function refundDirectCharge(stripe: Stripe, params: DirectRefundParams): Promise<Stripe.Refund> {
  if (typeof params.idempotencyKey !== "string" || params.idempotencyKey.trim() === "") {
    throw new Error("refundDirectCharge: idempotencyKey is required — without it a retry after a lost answer refunds twice");
  }
  if (typeof params.account !== "string" || !ACCOUNT_ID.test(params.account)) {
    throw new Error("refundDirectCharge: account must be a connected account id (acct_…)");
  }
  if (params.amount != null && !(Number.isInteger(params.amount) && params.amount >= 1)) {
    throw new Error("refundDirectCharge: amount must be a whole number in the smallest unit, at least 1");
  }
  return stripe.refunds.create(
    {
      payment_intent: params.paymentIntent,
      refund_application_fee: true,
      ...(params.amount != null ? { amount: params.amount } : {}),
    },
    { stripeAccount: params.account, idempotencyKey: params.idempotencyKey },
  );
}

// ── Pay in the page: direct-charge PaymentIntent (F053.17) ──────────────────

export interface ConnectPaymentIntentParams {
  /** The connected account (acct_…) the charge lives on. */
  account: string;
  /** Amount in the smallest unit (øre), a non-negative integer. */
  amount: number;
  /** ISO currency, e.g. "dkk". */
  currency: string;
  /**
   * The platform's fee in the smallest unit — REQUIRED, never defaulted: what the platform
   * takes is the caller's decision, not the package's (D-bdbb73). 0 is a valid decision.
   */
  applicationFeeAmount: number;
  metadata?: Stripe.MetadataParam;
  receiptEmail?: string;
  description?: string;
  /** Derive it from the domain object (e.g. `order:<id>`), never a fresh uuid per call. */
  idempotencyKey?: string;
  /** Replaces automatic payment methods (default) with an explicit list, e.g. ["card", "mobilepay"]. */
  paymentMethodTypes?: string[];
  /**
   * "manual" only RESERVES the amount when the customer pays; captureConnectPaymentIntent charges it
   * later, cancelConnectPaymentIntent releases it. "automatic" (default) charges at once.
   * A reservation is not a payment: its status is `requires_capture`, and it expires.
   */
  captureMethod?: "automatic" | "manual";
}

const ACCOUNT_ID = /^acct_[A-Za-z0-9]+$/;
const isUnitAmount = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0;

/**
 * Create a DIRECT-charge PaymentIntent ON the connected account, for Stripe's Payment Element
 * (pay in the page). The charge lives on the account, which pays Stripe's fee; the platform keeps
 * `application_fee_amount`. No `on_behalf_of` / `transfer_data` — those are destination-charge
 * concepts. Hand the browser `client_secret` AND the account id: Stripe.js must be initialised
 * with `{ stripeAccount }` for a direct charge. Webhooks: createStripeWebhookHandler with
 * `allowedAccounts`; refunds: refundDirectCharge.
 */
export async function createConnectPaymentIntent(
  stripe: Stripe,
  params: ConnectPaymentIntentParams,
): Promise<Stripe.PaymentIntent> {
  if (typeof params.account !== "string" || !ACCOUNT_ID.test(params.account)) {
    throw new Error("createConnectPaymentIntent: account must be a connected account id (acct_…)");
  }
  if (!isUnitAmount(params.amount)) {
    throw new Error("createConnectPaymentIntent: amount must be a non-negative integer in the smallest unit");
  }
  if (typeof params.currency !== "string" || params.currency.trim() === "") {
    throw new Error("createConnectPaymentIntent: currency is required");
  }
  if (!isUnitAmount(params.applicationFeeAmount) || params.applicationFeeAmount > params.amount) {
    throw new Error(
      "createConnectPaymentIntent: applicationFeeAmount is required — a non-negative integer no larger than amount (the platform's fee is the caller's decision)",
    );
  }
  if (params.idempotencyKey !== undefined && params.idempotencyKey.trim().length === 0) {
    throw new Error("createConnectPaymentIntent: idempotencyKey, when given, must not be blank");
  }
  if (params.captureMethod !== undefined && params.captureMethod !== "automatic" && params.captureMethod !== "manual") {
    throw new Error('createConnectPaymentIntent: captureMethod must be "automatic" or "manual"');
  }
  const body: Stripe.PaymentIntentCreateParams = {
    amount: params.amount,
    currency: params.currency,
    application_fee_amount: params.applicationFeeAmount,
    ...(params.metadata ? { metadata: params.metadata } : {}),
    ...(params.receiptEmail ? { receipt_email: params.receiptEmail } : {}),
    ...(params.description ? { description: params.description } : {}),
    ...(params.captureMethod === "manual" ? { capture_method: "manual" as const } : {}),
    ...(params.paymentMethodTypes?.length
      ? { payment_method_types: params.paymentMethodTypes }
      : { automatic_payment_methods: { enabled: true } }),
  };
  return stripe.paymentIntents.create(body, {
    stripeAccount: params.account,
    ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
  });
}

export interface CancelConnectPaymentIntentParams {
  /** PaymentIntent id on the connected account. */
  paymentIntent: string;
  /** The connected account the PaymentIntent lives on. */
  account: string;
}

export interface CaptureConnectPaymentIntentParams {
  /** PaymentIntent id (pi_…) on the connected account, created with captureMethod "manual". */
  paymentIntent: string;
  /** The connected account the PaymentIntent lives on. */
  account: string;
  /** REQUIRED. Derive it from the order (e.g. `capture:<orderId>`) so a retry after a lost answer is the SAME request. */
  idempotencyKey: string;
}

/**
 * Charge a reserved payment in full, on its connected account. Call it when the goods are sent or
 * ready. Stripe's refusal is thrown as it is (the reservation expired, or was already charged):
 * only a returned PaymentIntent with status "succeeded" means the customer has paid.
 */
export async function captureConnectPaymentIntent(
  stripe: Stripe,
  params: CaptureConnectPaymentIntentParams,
): Promise<Stripe.PaymentIntent> {
  if (typeof params.account !== "string" || !ACCOUNT_ID.test(params.account)) {
    throw new Error("captureConnectPaymentIntent: account must be a connected account id (acct_…)");
  }
  if (typeof params.paymentIntent !== "string" || !/^pi_[A-Za-z0-9]+$/.test(params.paymentIntent)) {
    throw new Error("captureConnectPaymentIntent: paymentIntent must be a PaymentIntent id (pi_…)");
  }
  if (typeof params.idempotencyKey !== "string" || params.idempotencyKey.trim() === "") {
    throw new Error("captureConnectPaymentIntent: idempotencyKey is required (the same key on every retry)");
  }
  return stripe.paymentIntents.capture(params.paymentIntent, {}, { stripeAccount: params.account, idempotencyKey: params.idempotencyKey });
}

/** Cancel a direct-charge PaymentIntent on its connected account: an abandoned cart, or release a reservation. */
export async function cancelConnectPaymentIntent(
  stripe: Stripe,
  params: CancelConnectPaymentIntentParams,
): Promise<Stripe.PaymentIntent> {
  if (typeof params.account !== "string" || !ACCOUNT_ID.test(params.account)) {
    throw new Error("cancelConnectPaymentIntent: account must be a connected account id (acct_…)");
  }
  return stripe.paymentIntents.cancel(params.paymentIntent, {}, { stripeAccount: params.account });
}

// ── Give the platform's fee back; list a clinic's charges (F053.19) ─────────

export interface RefundApplicationFeeParams {
  /** The application fee (fee_…) the platform took on the direct charge. */
  applicationFeeId: string;
  /** Part of the fee in the smallest unit; omit to refund what is left of it. */
  amountOre?: number;
  /** Derive it from the domain (e.g. `fee-refund:<orderId>:<refundNo>`) so a cron retry is the SAME request. */
  idempotencyKey: string;
}

export type RefundApplicationFeeResult =
  | { status: "refunded"; refund: Stripe.FeeRefund }
  /** Stripe refused because nothing is left to refund — read back from the fee, not guessed from the error. */
  | { status: "already_refunded"; fee: Stripe.ApplicationFee };

/**
 * Refund the platform's application fee. The fee is the PLATFORM's object, so the call is
 * made on the platform account — no `stripeAccount` (the clinic's header would send Stripe to
 * the wrong account). Note: `refundDirectCharge` already sends `refund_application_fee: true`,
 * so the fee goes back with that refund; this is for a charge refunded without its fee.
 */
export async function refundApplicationFee(
  stripe: Stripe,
  params: RefundApplicationFeeParams,
): Promise<RefundApplicationFeeResult> {
  if (typeof params.applicationFeeId !== "string" || !/^fee_[A-Za-z0-9]+$/.test(params.applicationFeeId)) {
    throw new Error("refundApplicationFee: applicationFeeId must be an application fee id (fee_…)");
  }
  if (typeof params.idempotencyKey !== "string" || params.idempotencyKey.trim() === "") {
    throw new Error("refundApplicationFee: idempotencyKey is required (the same key on every retry)");
  }
  if (params.amountOre !== undefined && !(isUnitAmount(params.amountOre) && params.amountOre >= 1)) {
    throw new Error("refundApplicationFee: amountOre must be a whole number of øre, at least 1");
  }
  try {
    const refund = await stripe.applicationFees.createRefund(
      params.applicationFeeId,
      params.amountOre !== undefined ? { amount: params.amountOre } : {},
      { idempotencyKey: params.idempotencyKey },
    );
    return { status: "refunded", refund };
  } catch (err) {
    const fee = await stripe.applicationFees.retrieve(params.applicationFeeId).catch(() => null);
    if (fee && fee.refunded === true) return { status: "already_refunded", fee };
    throw err;
  }
}

export interface ListConnectChargesParams {
  /** The connected account (acct_…) whose charges to list. */
  account: string;
  /** Window start, inclusive: a Date or unix seconds. */
  from: Date | number;
  /** Window end, exclusive: a Date or unix seconds. */
  to: Date | number;
}

export interface ConnectChargeRow {
  paymentIntentId: string | null;
  chargeId: string;
  /** Smallest unit (øre). */
  amount: number;
  /** Smallest unit; a reconciliation must not count a refunded charge as paid. */
  amountRefunded: number;
  /** "succeeded" | "pending" | "failed" — a failed charge is in the list too. A RESERVATION is "succeeded" as well: check `captured`. */
  status: Stripe.Charge.Status;
  /** False while the amount is only reserved, and for a reservation that was released. Not captured = not income. */
  captured: boolean;
  /** Smallest unit; what was actually charged (0 for a reservation). */
  amountCaptured: number;
  /** Unix seconds. */
  created: number;
  /** metadata.kind from the PaymentIntent (where createConnectPaymentIntent puts it), else from the charge. */
  kind: string | null;
}

const toUnix = (v: Date | number): number => (v instanceof Date ? Math.floor(v.getTime() / 1000) : v);

/** Every charge on a connected account in [from, to), all pages, for reconciliation against orders. */
export async function listConnectCharges(stripe: Stripe, params: ListConnectChargesParams): Promise<ConnectChargeRow[]> {
  if (typeof params.account !== "string" || !ACCOUNT_ID.test(params.account)) {
    throw new Error("listConnectCharges: account must be a connected account id (acct_…)");
  }
  const gte = toUnix(params.from);
  const lt = toUnix(params.to);
  if (!Number.isFinite(gte) || !Number.isFinite(lt) || gte >= lt) {
    throw new Error("listConnectCharges: from must be a valid time before to");
  }
  const rows: ConnectChargeRow[] = [];
  await stripe.charges
    .list({ created: { gte, lt }, limit: 100, expand: ["data.payment_intent"] }, { stripeAccount: params.account })
    .autoPagingEach((c) => {
      const pi = c.payment_intent;
      const piObj = pi && typeof pi === "object" ? pi : null;
      const kind = piObj?.metadata?.kind ?? c.metadata?.kind ?? null;
      rows.push({
        paymentIntentId: piObj ? piObj.id : typeof pi === "string" ? pi : null,
        chargeId: c.id,
        amount: c.amount,
        amountRefunded: c.amount_refunded,
        status: c.status,
        captured: c.captured,
        amountCaptured: c.amount_captured,
        created: c.created,
        kind,
      });
    });
  return rows;
}

/**
 * Reading the fields Stripe MOVES. The webhook chain is already ours, so the
 * payload is ours to dig in — otherwise each API change is discovered once per
 * repo, and always by a paying customer. See `./fields.ts`.
 */
export { readSubscriptionId, readPeriod } from "./fields.js";
export type { PeriodRead, PeriodUnreadable } from "./fields.js";

// F053.12 — the scheduled shape probe. Not a health check: Stripe never went
// down, it moved a field and everything kept answering 200.
// PRIMARY: Stripe's own published spec — no account, no key, no cleanup.
// Christian's question on 2026-09-08 is what redirected this: a test-mode probe
// is tied to ONE account, and Stripe publishes where its fields live openly.
export { checkSpecDrift, FIELD_EXPECTATIONS, STRIPE_SPEC_URL } from "./spec-drift.js";
export type { SpecDriftStatus, SpecDriftResult, FieldExpectation, FieldFinding, SpecDriftOptions } from "./spec-drift.js";

// SECONDARY: the account-based probe. Proves the readers work against a REAL
// payload, which the spec cannot — at the cost of a key and a Stripe account.
export { probeStripeShape, LiveKeyRefused } from "./probe.js";
export type { ProbeStatus, ProbeResult, ReaderReport, ResolvedFrom, ProbeOptions } from "./probe.js";

export type { Stripe };
