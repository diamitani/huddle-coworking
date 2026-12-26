// GET /api/billing/confirm?session_id=cs_... — Stripe's success_url.
// Re-checks the session with Stripe, records the upgrade right away (so it
// doesn't wait on the webhook), refreshes the listing's pages, then sends
// the buyer to the thank-you page.
import { NextRequest, NextResponse } from "next/server"
import { getPaidCheckout } from "@/lib/billing"
import { findBySubscription, refreshListingPages, savePaidTier } from "@/lib/paid-tiers"
import { getSpaceBySlug } from "@/lib/directory-server"

export const dynamic = "force-dynamic"

export async function GET(req: NextRequest) {
  const sessionId = req.nextUrl.searchParams.get("session_id") || ""
  const paid = await getPaidCheckout(sessionId)
  if (paid && getSpaceBySlug(paid.spaceSlug)) {
    try {
      // An old success link must never switch a cancelled upgrade back on.
      const existing = await findBySubscription(paid.subscriptionId)
      if (existing && !existing.active) throw new Error("subscription-ended")
      await savePaidTier({
        space_slug: paid.spaceSlug,
        tier: paid.tier,
        active: true,
        subscription_id: paid.subscriptionId,
        customer_email: paid.customerEmail,
        livemode: paid.livemode,
      })
      refreshListingPages(paid.spaceSlug)
    } catch {
      // The webhook records it as well.
    }
  }
  const to = new URL("/pricing/success", req.nextUrl.origin)
  if (sessionId) to.searchParams.set("session_id", sessionId)
  return NextResponse.redirect(to, 303)
}
