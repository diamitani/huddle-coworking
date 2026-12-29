// Paid Featured / Premium listings via Stripe Checkout (subscriptions).
// Server-authoritative pricing: the browser only ever sends a tier id and a
// listing slug, never an amount. Talks to Stripe's REST API with fetch, so
// no extra package is needed (same pattern as StagePath and Submissionly).
//
// Env vars (set in Vercel, never in code):
//   STRIPE_SECRET_KEY      sk_test_... while testing, sk_live_... to go live
//   STRIPE_WEBHOOK_SECRET  whsec_... from the Stripe webhook endpoint
import "server-only"
import { createHmac, timingSafeEqual } from "crypto"
import { SITE_URL } from "./directory"

export type PaidTier = "featured" | "premium"

export const PAID_PLANS: Record<PaidTier, { name: string; priceCents: number; trialDays: number; description: string }> = {
  featured: {
    name: "Featured Listing",
    priceCents: 4900,
    trialDays: 30,
    description: "Featured badge, top placement in search and on your city page, homepage rotation.",
  },
  premium: {
    name: "Premium Listing",
    priceCents: 9900,
    trialDays: 0,
    description: "Everything in Featured plus the top homepage slot, city-page banner and a quarterly report.",
  },
}

export function isPaidTier(v: unknown): v is PaidTier {
  return v === "featured" || v === "premium"
}

export function getStripeSecretKey(): string | null {
  const key = process.env.STRIPE_SECRET_KEY?.trim()
  return key ? key : null
}

/** Where Stripe sends people back to. Production uses the real domain;
 * preview deployments use their own URL so test checkouts work there. */
export function appOrigin(): string {
  if (process.env.VERCEL_ENV === "production") return SITE_URL
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`
  return "http://localhost:3000"
}

async function stripe(path: string, init?: { method?: string; form?: URLSearchParams }) {
  const key = getStripeSecretKey()
  if (!key) throw new Error("stripe-not-configured")
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${key}`,
      ...(init?.form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    body: init?.form?.toString(),
    cache: "no-store",
  })
  const data = (await res.json()) as Record<string, unknown> & { error?: { message?: string } }
  if (!res.ok) throw new Error(data.error?.message || `Stripe request failed (${res.status})`)
  return data
}

export async function createListingCheckout(params: {
  tier: PaidTier
  spaceSlug: string
  spaceName: string
  email?: string
}): Promise<{ url: string; id: string }> {
  const plan = PAID_PLANS[params.tier]
  const origin = appOrigin()
  const form = new URLSearchParams()
  form.set("mode", "subscription")
  form.set("success_url", `${origin}/api/billing/confirm?session_id={CHECKOUT_SESSION_ID}`)
  form.set("cancel_url", `${origin}/pricing?space=${encodeURIComponent(params.spaceSlug)}&checkout=cancelled`)
  form.set("line_items[0][quantity]", "1")
  form.set("line_items[0][price_data][currency]", "usd")
  form.set("line_items[0][price_data][unit_amount]", String(plan.priceCents))
  form.set("line_items[0][price_data][recurring][interval]", "month")
  form.set("line_items[0][price_data][product_data][name]", `Huddle ${plan.name}: ${params.spaceName}`.slice(0, 250))
  form.set("line_items[0][price_data][product_data][description]", plan.description)
  form.set("allow_promotion_codes", "true")
  if (plan.trialDays > 0) form.set("subscription_data[trial_period_days]", String(plan.trialDays))
  // Same metadata on the session and on the subscription, so renewals,
  // failed payments and cancellations can be matched back to the listing.
  for (const prefix of ["metadata", "subscription_data[metadata]"]) {
    form.set(`${prefix}[app]`, "huddle")
    form.set(`${prefix}[tier]`, params.tier)
    form.set(`${prefix}[space_slug]`, params.spaceSlug)
  }
  if (params.email) form.set("customer_email", params.email)

  const data = await stripe("checkout/sessions", { method: "POST", form })
  const url = String(data.url || "")
  if (!url.startsWith("https://checkout.stripe.com/")) throw new Error("Unexpected checkout URL from Stripe.")
  return { url, id: String(data.id || "") }
}

export interface PaidCheckout {
  spaceSlug: string
  tier: PaidTier
  subscriptionId: string
  customerEmail: string
  livemode: boolean
}

/** Re-reads a finished Checkout Session from Stripe and returns the paid
 * listing upgrade, or null if it isn't a paid Huddle subscription. */
export async function getPaidCheckout(sessionId: string): Promise<PaidCheckout | null> {
  const id = sessionId.trim()
  if (!/^cs_(test|live)_[a-zA-Z0-9]{1,250}$/.test(id)) return null
  try {
    const s = await stripe(`checkout/sessions/${encodeURIComponent(id)}`)
    return paidCheckoutFromSession(s)
  } catch {
    return null
  }
}

export function paidCheckoutFromSession(s: Record<string, unknown>): PaidCheckout | null {
  const meta = (s.metadata || {}) as Record<string, string>
  if (meta.app !== "huddle" || !isPaidTier(meta.tier) || !meta.space_slug) return null
  // A free-trial signup completes with "no_payment_required" (card saved,
  // first charge after the trial); a straight subscription completes "paid".
  if (s.mode !== "subscription" || s.status !== "complete") return null
  if (s.payment_status !== "paid" && s.payment_status !== "no_payment_required") return null
  if (!liveModeAllowed(Boolean(s.livemode))) return null
  const details = (s.customer_details || {}) as Record<string, string>
  return {
    spaceSlug: meta.space_slug,
    tier: meta.tier,
    subscriptionId: typeof s.subscription === "string" ? s.subscription : "",
    customerEmail: details.email || (typeof s.customer_email === "string" ? s.customer_email : ""),
    livemode: Boolean(s.livemode),
  }
}

/** The live site only honors real (live-mode) payments; test payments
 * only count on preview deployments and local dev. */
export function liveModeAllowed(livemode: boolean): boolean {
  return process.env.VERCEL_ENV !== "production" || livemode
}

/** Verifies the Stripe-Signature header (v1 HMAC-SHA256, 5-minute window). */
export function verifyWebhookSignature(payload: string, header: string | null): boolean {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim()
  if (!secret || !header) return false
  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const i = kv.indexOf("=")
      return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()]
    })
  ) as Record<string, string>
  const t = Number(parts.t)
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > 300) return false
  const expected = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex")
  const signatures = header
    .split(",")
    .filter((kv) => kv.trim().startsWith("v1="))
    .map((kv) => kv.trim().slice(3))
  return signatures.some((sig) => {
    const a = Buffer.from(sig)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
  })
}

/** Subscription statuses that keep a listing upgraded. past_due keeps the
 * badge while Stripe retries the card; canceled/unpaid removes it. */
export function subscriptionKeepsTier(status: unknown): boolean {
  return status === "active" || status === "trialing" || status === "past_due"
}
