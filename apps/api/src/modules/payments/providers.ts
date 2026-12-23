import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "../../config.js";
import { ApiError } from "../../lib/util.js";
import { HOME } from "../../lib/countries.js";

/**
 * Payment service providers (PSPs) for money in (deposits) and money out (withdrawals to a Nigerian bank account).
 *
 *  - Paystack    https://paystack.com/docs/api   amounts in kobo; webhook signed with HMAC-SHA512 of the raw body
 *  - Flutterwave https://developer.flutterwave.com/docs  (v3) amounts in naira; webhook carries the "secret hash" you set
 *  - Sandbox     no keys set (dev and tests): everything succeeds at once, nothing leaves the machine
 *
 * Ghana runs on Paystack only: a Paystack business registered in Ghana has its own keys (PAYSTACK_SECRET_KEY_GH), its own
 * balance in cedis and its own webhook (/v1/webhooks/paystack/gh). Amounts are in pesewas; payouts go to a bank account
 * or a mobile money wallet.
 *
 * Test keys (sk_test_…, FLWSECK_TEST-…) talk to each provider's own sandbox, so the same code is used for testing
 * and live; only the keys change. Whatever the provider says, a deposit is only credited after we verify it with
 * the provider's API (or a signed webhook), and only for the amount it confirms.
 */
export type ProviderName = "paystack" | "flutterwave" | "sandbox";
export type PayStatus = "success" | "failed" | "pending";

export interface DepositInit { reference: string; amountKobo: number; email: string; name: string | null; phone: string; callbackUrl: string }
export type PayoutMethod = "bank" | "mobile_money";
/** Where a payout can go: a bank, or a mobile money network (then the account number is the wallet's phone number). */
export interface Bank { code: string; name: string; type?: PayoutMethod }
export interface TransferInit { reference: string; amountKobo: number; bankCode: string; accountNo: string; accountName: string; narration: string; method?: PayoutMethod }
/** What a provider's webhook told us, after its signature checked out. */
export type WebhookEvent =
  | { type: "deposit"; reference: string; status: PayStatus }
  /** Money transferred into a user's own pay-in account (no checkout, so the reference is the provider's). */
  | { type: "payin"; reference: string; customerRef: string }
  | { type: "transfer"; reference: string; status: PayStatus; reason?: string }
  | { type: "ignored" };

export interface PaymentProvider {
  name: ProviderName;
  initDeposit(d: DepositInit): Promise<{ checkoutUrl: string; providerRef?: string }>;
  verifyDeposit(reference: string): Promise<{ status: PayStatus; amountKobo: number; providerRef?: string; channel?: string }>;
  listBanks(): Promise<Bank[]>;
  resolveAccount(accountNo: string, bankCode: string): Promise<{ accountName: string }>;
  transfer(t: TransferInit): Promise<{ status: PayStatus; providerRef?: string; reason?: string }>;
  verifyTransfer(reference: string): Promise<{ status: PayStatus; reason?: string }>;
  parseWebhook(headers: Record<string, unknown>, rawBody: string): WebhookEvent;
  /** A bank account in the user's name that credits their wallet (dedicated virtual account). Optional per provider. */
  createPayInAccount?(u: { email: string; firstName: string; lastName: string; phone: string }): Promise<PayInAccount>;
}
export interface PayInAccount { bankName: string; accountNo: string; accountName: string; customerRef: string }

// Swappable for tests, so no test ever calls a real provider.
let doFetch: typeof fetch = (...a) => fetch(...a);
export function setPaymentFetch(f: typeof fetch | null) { doFetch = f ?? ((...a) => fetch(...a)); }

const pspError = (provider: string, message: string, status = 502) =>
  new ApiError(status, "payment_provider_error", message || `${provider} didn't respond. Try again in a minute`, { provider });

async function callJson(provider: string, url: string, init: RequestInit & { secret: string }): Promise<any> {
  let res: Response;
  try {
    res = await doFetch(url, {
      ...init,
      headers: { authorization: `Bearer ${init.secret}`, "content-type": "application/json", accept: "application/json", ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw pspError(provider, `${provider} didn't respond. Try again in a minute`);
  }
  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) throw pspError(provider, body?.message ?? `${provider} error ${res.status}`, res.status >= 500 ? 502 : 400);
  return body;
}

const sameText = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

// ---------------------------------------------------------------------------------------------------------------
const PAYSTACK_MARKET = {
  NG: { currency: "NGN", channels: ["bank_transfer", "ussd", "card", "bank"], recipient: "nuban" },
  GH: { currency: "GHS", channels: ["mobile_money", "card", "bank_transfer"], recipient: "ghipss" },
} as const;
/** Paystack lists these Ghanaian banks but says it can't send transfers to them. */
const GH_NO_TRANSFERS = /^(absa|ecobank|bank of ghana|omnibsic|societe generale|société générale)/i;

export class PaystackProvider implements PaymentProvider {
  name = "paystack" as const;
  private base = "https://api.paystack.co";
  private m: (typeof PAYSTACK_MARKET)[keyof typeof PAYSTACK_MARKET];
  createPayInAccount?: PaymentProvider["createPayInAccount"];
  constructor(private secret: string, private country: keyof typeof PAYSTACK_MARKET = "NG") {
    this.m = PAYSTACK_MARKET[country];
    if (country === "NG") this.createPayInAccount = (u) => this.dedicatedAccount(u); // not offered in Ghana yet: people pay in at checkout
  }
  private req(path: string, init: RequestInit = {}) { return callJson("Paystack", this.base + path, { ...init, secret: this.secret }); }

  async initDeposit(d: DepositInit) {
    const r = await this.req("/transaction/initialize", {
      method: "POST",
      body: JSON.stringify({
        email: d.email, amount: d.amountKobo, currency: this.m.currency, reference: d.reference, callback_url: d.callbackUrl,
        channels: this.m.channels, metadata: { phone: d.phone, name: d.name },
      }),
    });
    return { checkoutUrl: r.data.authorization_url as string, providerRef: r.data.access_code as string };
  }
  async verifyDeposit(reference: string) {
    const r = await this.req(`/transaction/verify/${encodeURIComponent(reference)}`);
    const s = r.data?.status as string;
    const ok = s === "success" && r.data.currency === this.m.currency;
    return { status: ok ? "success" : s === "failed" || s === "abandoned" || s === "reversed" ? "failed" : "pending", amountKobo: Number(r.data?.amount ?? 0), providerRef: String(r.data?.id ?? ""), channel: r.data?.channel } as const;
  }
  async listBanks(): Promise<Bank[]> {
    if (this.country === "GH") {
      const [banks, momo] = await Promise.all([this.req("/bank?country=ghana&currency=GHS&perPage=200"), this.req("/bank?country=ghana&currency=GHS&type=mobile_money")]);
      const wallets = (momo.data as any[]).filter((b) => b.active !== false).map((b) => ({ code: String(b.code), name: String(b.name), type: "mobile_money" as const }));
      const isWallet = new Set(wallets.map((w) => w.code));
      return [...wallets, ...(banks.data as any[]).filter((b) => b.active !== false && b.type !== "mobile_money" && !isWallet.has(String(b.code)) && !GH_NO_TRANSFERS.test(b.name))
        .map((b) => ({ code: String(b.code), name: String(b.name), type: "bank" as const }))];
    }
    const r = await this.req("/bank?country=nigeria&currency=NGN&perPage=200");
    return (r.data as any[]).filter((b) => b.active !== false).map((b) => ({ code: String(b.code), name: String(b.name) }));
  }
  async resolveAccount(accountNo: string, bankCode: string) {
    const r = await this.req(`/bank/resolve?account_number=${accountNo}&bank_code=${encodeURIComponent(bankCode)}`);
    return { accountName: String(r.data.account_name) };
  }
  async transfer(t: TransferInit) {
    const rec = await this.req("/transferrecipient", {
      method: "POST",
      body: JSON.stringify({ type: t.method === "mobile_money" ? "mobile_money" : this.m.recipient, name: t.accountName, account_number: t.accountNo, bank_code: t.bankCode, currency: this.m.currency }),
    });
    const r = await this.req("/transfer", {
      method: "POST",
      body: JSON.stringify({ source: "balance", amount: t.amountKobo, recipient: rec.data.recipient_code, reference: t.reference, reason: t.narration, currency: this.m.currency }),
    });
    return { status: mapPaystackTransfer(r.data?.status), providerRef: String(r.data?.transfer_code ?? "") };
  }
  async verifyTransfer(reference: string) {
    const r = await this.req(`/transfer/verify/${encodeURIComponent(reference)}`);
    return { status: mapPaystackTransfer(r.data?.status), reason: r.data?.reason };
  }
  /**
   * Dedicated virtual account (Paystack DVA): create the customer, then the account. Needs DVA enabled on the Paystack
   * business. PAYSTACK_DVA_BANK picks the bank ("wema-bank", "titan-paystack"; test keys: "test-bank").
   * NOTE: written from Paystack's API as we know it; confirm the fields in test mode before going live.
   */
  private async dedicatedAccount(u: { email: string; firstName: string; lastName: string; phone: string }): Promise<PayInAccount> {
    const c = await this.req("/customer", { method: "POST", body: JSON.stringify({ email: u.email, first_name: u.firstName, last_name: u.lastName, phone: u.phone }) });
    const customer = String(c.data?.customer_code ?? "");
    if (!customer) throw pspError("Paystack", "Paystack didn't create the customer");
    const bank = process.env.PAYSTACK_DVA_BANK ?? (this.secret.startsWith("sk_test_") ? "test-bank" : "wema-bank");
    const r = await this.req("/dedicated_account", { method: "POST", body: JSON.stringify({ customer, preferred_bank: bank }) });
    return { bankName: String(r.data?.bank?.name ?? "Bank"), accountNo: String(r.data?.account_number ?? ""), accountName: String(r.data?.account_name ?? ""), customerRef: customer };
  }
  parseWebhook(headers: Record<string, unknown>, raw: string): WebhookEvent {
    const sig = String(headers["x-paystack-signature"] ?? "");
    const want = createHmac("sha512", this.secret).update(raw).digest("hex");
    if (!sig || !sameText(sig, want)) throw new ApiError(401, "bad_signature", "Invalid webhook signature");
    const b = JSON.parse(raw);
    const ref = String(b.data?.reference ?? "");
    switch (b.event) {
      case "charge.success":
        // A transfer into a dedicated virtual account: there was no checkout, so find the user by customer.
        if (b.data?.channel === "dedicated_nuban" && b.data?.customer?.customer_code) {
          return { type: "payin", reference: ref, customerRef: String(b.data.customer.customer_code) };
        }
        return { type: "deposit", reference: ref, status: "success" };
      case "transfer.success": return { type: "transfer", reference: ref, status: "success" };
      case "transfer.failed":
      case "transfer.reversed": return { type: "transfer", reference: ref, status: "failed", reason: b.data?.reason ?? b.event };
      default: return { type: "ignored" };
    }
  }
}
function mapPaystackTransfer(s: string | undefined): PayStatus {
  if (s === "success") return "success";
  if (s === "failed" || s === "reversed" || s === "abandoned" || s === "rejected") return "failed";
  return "pending"; // pending, received, otp, queued
}

// ---------------------------------------------------------------------------------------------------------------
export class FlutterwaveProvider implements PaymentProvider {
  name = "flutterwave" as const;
  private base = "https://api.flutterwave.com/v3";
  constructor(private secret: string, private webhookHash: string) {}
  private req(path: string, init: RequestInit = {}) { return callJson("Flutterwave", this.base + path, { ...init, secret: this.secret }); }

  async initDeposit(d: DepositInit) {
    const r = await this.req("/payments", {
      method: "POST",
      body: JSON.stringify({
        tx_ref: d.reference, amount: d.amountKobo / 100, currency: "NGN", redirect_url: d.callbackUrl,
        payment_options: "banktransfer,ussd,card", customer: { email: d.email, phonenumber: d.phone, name: d.name ?? "Hourpay customer" },
        customizations: { title: "Hourpay", description: "Add money to your Hourpay wallet" },
      }),
    });
    return { checkoutUrl: r.data.link as string };
  }
  async verifyDeposit(reference: string) {
    const r = await this.req(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`);
    const s = String(r.data?.status ?? "").toLowerCase();
    const ok = s === "successful" && r.data.currency === "NGN";
    return { status: ok ? "success" : s === "failed" || s === "cancelled" ? "failed" : "pending", amountKobo: Math.round(Number(r.data?.amount ?? 0) * 100), providerRef: String(r.data?.id ?? ""), channel: r.data?.payment_type } as const;
  }
  async listBanks() {
    const r = await this.req("/banks/NG");
    return (r.data as any[]).map((b) => ({ code: String(b.code), name: String(b.name) }));
  }
  async resolveAccount(accountNo: string, bankCode: string) {
    const r = await this.req("/accounts/resolve", { method: "POST", body: JSON.stringify({ account_number: accountNo, account_bank: bankCode }) });
    return { accountName: String(r.data.account_name) };
  }
  async transfer(t: TransferInit) {
    const r = await this.req("/transfers", {
      method: "POST",
      body: JSON.stringify({
        account_bank: t.bankCode, account_number: t.accountNo, amount: t.amountKobo / 100, currency: "NGN", debit_currency: "NGN",
        narration: t.narration, reference: t.reference, beneficiary_name: t.accountName,
      }),
    });
    return { status: mapFlwTransfer(r.data?.status), providerRef: String(r.data?.id ?? "") };
  }
  async verifyTransfer(reference: string) {
    const r = await this.req(`/transfers?reference=${encodeURIComponent(reference)}`);
    const t = Array.isArray(r.data) ? r.data[0] : r.data;
    return { status: mapFlwTransfer(t?.status), reason: t?.complete_message };
  }
  parseWebhook(headers: Record<string, unknown>, raw: string): WebhookEvent {
    const hash = String(headers["verif-hash"] ?? "");
    if (!this.webhookHash || !hash || !sameText(hash, this.webhookHash)) throw new ApiError(401, "bad_signature", "Invalid webhook signature");
    const b = JSON.parse(raw);
    const d = b.data ?? {};
    if (b.event === "charge.completed") return { type: "deposit", reference: String(d.tx_ref ?? ""), status: String(d.status).toLowerCase() === "successful" ? "success" : "failed" };
    if (b.event === "transfer.completed" || b["event.type"] === "Transfer") {
      return { type: "transfer", reference: String(d.reference ?? ""), status: mapFlwTransfer(d.status), reason: d.complete_message };
    }
    return { type: "ignored" };
  }
}
function mapFlwTransfer(s: string | undefined): PayStatus {
  const x = String(s ?? "").toUpperCase();
  if (x === "SUCCESSFUL") return "success";
  if (x === "FAILED") return "failed";
  return "pending"; // NEW, PENDING
}

// ---------------------------------------------------------------------------------------------------------------
/** No keys: money "arrives" and "leaves" at once. Dev and tests only; refused in production. */
export class SandboxProvider implements PaymentProvider {
  name = "sandbox" as const;
  createPayInAccount?: PaymentProvider["createPayInAccount"];
  constructor(private country = "NG") { if (country === "NG") this.createPayInAccount = (u) => this.madeUpAccount(u); }
  private async madeUpAccount(u: { phone: string; firstName: string; lastName: string }): Promise<PayInAccount> {
    const n = createHmac("sha256", "payin").update(u.phone).digest().readUInt32BE(0) % 1_000_000_000;
    return { bankName: config.payInBank, accountNo: `9${String(n).padStart(9, "0")}`, accountName: `Hourpay / ${u.firstName} ${u.lastName}`.trim(), customerRef: `sbx_${u.phone}` };
  }
  static banks: Bank[] = [
    { code: "058", name: "Guaranty Trust Bank" }, { code: "044", name: "Access Bank" }, { code: "011", name: "First Bank of Nigeria" },
    { code: "033", name: "United Bank For Africa" }, { code: "057", name: "Zenith Bank" }, { code: "035", name: "Wema Bank" },
    { code: "50515", name: "Moniepoint MFB" }, { code: "999992", name: "OPay" }, { code: "50211", name: "Kuda Bank" }, { code: "100004", name: "PalmPay" },
  ];
  static ghanaBanks: Bank[] = [
    { code: "MTN", name: "MTN MoMo", type: "mobile_money" }, { code: "VOD", name: "Telecel Cash", type: "mobile_money" }, { code: "ATL", name: "AirtelTigo Money", type: "mobile_money" },
    { code: "040100", name: "GCB Bank", type: "bank" }, { code: "130100", name: "Fidelity Bank Ghana", type: "bank" }, { code: "190100", name: "Stanbic Bank Ghana", type: "bank" },
  ];
  /** The sandbox account name is whoever the API says owns the account (set per test), else "Test Account". */
  static names = new Map<string, string>();
  async initDeposit(d: DepositInit) {
    const u = new URL(d.callbackUrl);
    u.searchParams.set("reference", d.reference);
    u.searchParams.set("sandbox", "1");
    return { checkoutUrl: u.toString() };
  }
  async verifyDeposit(reference: string) { return { status: "success" as const, amountKobo: -1, providerRef: `sbx_${reference}`, channel: "sandbox" }; }
  async listBanks() { return this.country === "GH" ? SandboxProvider.ghanaBanks : SandboxProvider.banks; }
  async resolveAccount(accountNo: string) { return { accountName: SandboxProvider.names.get(accountNo) ?? "Test Account" }; }
  async transfer(t: TransferInit) { return { status: "success" as const, providerRef: `sbx_${t.reference}` }; }
  async verifyTransfer() { return { status: "success" as const }; }
  parseWebhook(): WebhookEvent { return { type: "ignored" }; }
}

// ---------------------------------------------------------------------------------------------------------------
const cache = new Map<string, PaymentProvider>();
/** The payment accounts set up for a country. */
export function providers(country = HOME): PaymentProvider[] {
  const out: PaymentProvider[] = [];
  const p = config.payments;
  if (country !== HOME) {
    if (country === "GH" && p.paystackSecretGh) out.push(cache.get("paystack:GH") ?? cache.set("paystack:GH", new PaystackProvider(p.paystackSecretGh, "GH")).get("paystack:GH")!);
    if (country === "GH" && out.length === 0 && !config.isProd) out.push(cache.get("sandbox:GH") ?? cache.set("sandbox:GH", new SandboxProvider("GH")).get("sandbox:GH")!);
    return out;
  }
  if (p.paystackSecret) out.push(cache.get("paystack") ?? cache.set("paystack", new PaystackProvider(p.paystackSecret)).get("paystack")!);
  if (p.flutterwaveSecret) out.push(cache.get("flutterwave") ?? cache.set("flutterwave", new FlutterwaveProvider(p.flutterwaveSecret, p.flutterwaveWebhookHash)).get("flutterwave")!);
  if (out.length === 0 && !config.isProd) out.push(cache.get("sandbox") ?? cache.set("sandbox", new SandboxProvider()).get("sandbox")!);
  return out;
}
export function provider(name?: string | null, country = HOME): PaymentProvider {
  const all = providers(country);
  if (all.length === 0) throw new ApiError(503, "payments_not_configured", "Payments aren't set up yet. Contact Hourpay support");
  return (name && all.find((p) => p.name === name)) || all[0];
}
/** Withdrawals go through the payout provider (PAYOUT_PROVIDER), else the first configured. */
export function payoutProvider(country = HOME): PaymentProvider {
  return provider(config.payments.payoutProvider, country);
}
/** Tests only: forget built providers after changing keys in config. */
export function resetProviders() { cache.clear(); }
