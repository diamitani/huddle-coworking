// POST /api/billing/webhook — Stripe tells us about payments here.
// Point a Stripe webhook endpoint at https://huddleco.work/api/billing/webhook
// with these events: checkout.session.completed,
// customer.subscription.updated, customer.subscription.deleted.
// Every request is signature-checked with STRIPE_WEBHOOK_SECRET.
import { NextRequest, NextResponse } from "next/server"
import {
  isPaidTier,
  liveModeAllowed,
  paidCheckoutFromSession,
  subscriptionKeepsTier,
  verifyWebhookSignature,
} from "@/lib/billing"
import { findBySubscription, refreshListingPages, savePaidTier } from "@/lib/paid-tiers"
import { getSpaceBySlug } from "@/lib/directory-server"

export const dynamic = "force-dynamic"

export async function POST(req: NextRequest) {
  const payload = await req.text()
  if (!verifyWebhookSignature(payload, req.headers.get("stripe-signature"))) {
    return NextResponse.json({ error: "Invalid signature." }, { status: 400 })
  }

  let event: { type?: string; livemode?: boolean; data?: { object?: Record<string, unknown> } }
  try {
    event = JSON.parse(payload)
  } catch {
    return NextResponse.json({ error: "Invalid payload." }, { status: 400 })
  }
  const obj = event.data?.object ?? {}
  if (!liveModeAllowed(Boolean(event.livemode))) {
    return NextResponse.json({ received: true, ignored: "test-mode event on production" })
  }

  try {
    if (event.type === "checkout.session.completed") {
      const paid = paidCheckoutFromSession(obj)
      if (paid && getSpaceBySlug(paid.spaceSlug)) {
        await savePaidTier({
          space_slug: paid.spaceSlug,
          tier: paid.tier,
          active: true,
          subscription_id: paid.subscriptionId,
          customer_email: paid.customerEmail,
          livemode: paid.livemode,
        })
        refreshListingPages(paid.spaceSlug)
      }
    } else if (
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      const meta = (obj.metadata || {}) as Record<string, string>
      if (meta.app === "huddle") {
        const subscriptionId = String(obj.id || "")
        const existing = await findBySubscription(subscriptionId)
        const slug = existing?.space_slug || meta.space_slug
        const tier = isPaidTier(meta.tier) ? meta.tier : existing?.tier
        if (slug && tier && getSpaceBySlug(slug)) {
          const active = event.type === "customer.subscription.updated" && subscriptionKeepsTier(obj.status)
          await savePaidTier({
            space_slug: slug,
            tier,
            active,
            subscription_id: subscriptionId,
            customer_email: existing?.customer_email || "",
            livemode: Boolean(obj.livemode),
          })
          refreshListingPages(slug)
        }
      }
    }
  } catch {
    // Tell Stripe to retry later.
    return NextResponse.json({ error: "Could not record event." }, { status: 500 })
  }

  return NextResponse.json({ received: true })
}
