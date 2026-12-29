// /pricing/success — the thank-you page after Stripe Checkout.
// /api/billing/confirm has already recorded the upgrade; this page
// re-reads the session from Stripe (never trusts the URL) to show it.
import Link from "next/link"
import type { Metadata } from "next"
import { CheckCircle2, ArrowRight } from "lucide-react"
import { getPaidCheckout, PAID_PLANS } from "@/lib/billing"
import { getSpaceBySlug } from "@/lib/directory-server"

export const dynamic = "force-dynamic"
export const metadata: Metadata = { title: "You're upgraded — Huddle", robots: { index: false } }

export default async function PricingSuccessPage({
  searchParams,
}: {
  searchParams: Promise<{ session_id?: string }>
}) {
  const { session_id } = await searchParams
  const paid = session_id ? await getPaidCheckout(session_id) : null
  const found = paid ? getSpaceBySlug(paid.spaceSlug) : null


  return (
    <div className="min-h-screen pt-24 pb-20 bg-warm-100">
      <div className="max-w-xl mx-auto px-4 sm:px-6">
        <div className="bg-white rounded-2xl border border-warm-200 p-8 text-center">
          {paid && found ? (
            <>
              <div className="w-16 h-16 rounded-full bg-green-100 flex items-center justify-center mx-auto mb-4">
                <CheckCircle2 className="w-8 h-8 text-green-600" />
              </div>
              <h1 className="text-2xl font-heading font-bold text-navy-500 mb-2">
                {found.space.name} is now {PAID_PLANS[paid.tier].name.replace(" Listing", "")}
              </h1>
              <p className="text-warm-700 text-sm mb-6">
                Your badge and top placement go live within a few minutes. Stripe is emailing a confirmation
                to {paid.customerEmail || "your email"}. To cancel any time, email
                pat@salesgency.com.
              </p>
              <Link
                href={`/spaces/${found.space.slug}`}
                className="inline-flex items-center gap-2 bg-brand-500 text-white px-6 py-3 rounded-xl font-semibold hover:bg-brand-600 transition-all"
              >
                See your listing <ArrowRight className="w-4 h-4" />
              </Link>
            </>
          ) : (
            <>
              <h1 className="text-2xl font-heading font-bold text-navy-500 mb-2">
                We couldn&apos;t confirm that payment
              </h1>
              <p className="text-warm-700 text-sm mb-6">
                If you were charged, your upgrade will still appear shortly. Questions? Reach us
                on the contact page.
              </p>
              <Link href="/contact" className="text-brand-600 font-medium">
                Contact Huddle
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
