// POST /api/billing/checkout — start a Stripe Checkout for one listing.
// Body: { tier: "featured" | "premium", space_slug: string, email?: string }
// Returns { url } to redirect to, or 503 { fallback: "waitlist" } when
// Stripe isn't switched on yet so the page can keep the waitlist working.
import { NextRequest, NextResponse } from "next/server"
import { createListingCheckout, getStripeSecretKey, isPaidTier } from "@/lib/billing"
import { getSpaceBySlug } from "@/lib/directory-server"
import { rateLimit, clientIp, validEmail, clean } from "@/lib/abuse"

export const dynamic = "force-dynamic"

export async function POST(req: NextRequest) {
  if (!rateLimit(`checkout:${clientIp(req)}`, 20, 60 * 60 * 1000)) {
    return NextResponse.json({ error: "Too many requests. Please try again later." }, { status: 429 })
  }

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: "Invalid request body." }, { status: 400 })
  }

  if (!isPaidTier(body.tier)) {
    return NextResponse.json({ error: "Please choose Featured or Premium." }, { status: 400 })
  }
  const slug = clean(body.space_slug, 140)
  const found = slug ? getSpaceBySlug(slug) : null
  if (!found) {
    return NextResponse.json({ error: "Please pick your space from the list." }, { status: 400 })
  }
  const email = clean(body.email, 254)
  if (email && !validEmail(email)) {
    return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 })
  }

  if (!getStripeSecretKey()) {
    return NextResponse.json(
      { error: "Online checkout isn't open yet.", fallback: "waitlist" },
      { status: 503 }
    )
  }

  try {
    const session = await createListingCheckout({
      tier: body.tier,
      spaceSlug: found.space.slug,
      spaceName: found.space.name,
      email: email || undefined,
    })
    return NextResponse.json({ url: session.url }, { status: 201 })
  } catch {
    return NextResponse.json({ error: "Couldn't start checkout. Please try again." }, { status: 502 })
  }
}
