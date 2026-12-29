// Which listings are currently paying for Featured / Premium.
// One small JSON record per listing in the private Vercel Blob store
// (huddle/billing/tiers/<slug>.json), written by Stripe checkout + webhook.
// Pages call loadPaidTiers() before reading listings so paid upgrades show
// up without anyone editing featured.json by hand.
import "server-only"
import { put, list } from "@vercel/blob"
import type { PaidTier } from "./billing"
import { revalidatePath } from "next/cache"
import { setPaidTierOverrides, getSpaceBySlug } from "./directory-server"

export interface PaidTierRecord {
  space_slug: string
  tier: PaidTier
  active: boolean
  subscription_id: string
  customer_email: string
  livemode: boolean
  updated_at: string
}

const PREFIX = "huddle/billing/tiers/"
const CACHE_MS = 60_000
let cache: { at: number; map: Record<string, PaidTier> } | null = null

function hasBlob(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN)
}

export async function listPaidTierRecords(): Promise<PaidTierRecord[]> {
  if (!hasBlob()) return []
  const token = process.env.BLOB_READ_WRITE_TOKEN!
  const out: PaidTierRecord[] = []
  let cursor: string | undefined
  do {
    const page = await list({ prefix: PREFIX, limit: 1000, cursor })
    for (const b of page.blobs) {
      try {
        const res = await fetch(b.url, { headers: { authorization: `Bearer ${token}` }, cache: "no-store" })
        if (res.ok) out.push((await res.json()) as PaidTierRecord)
      } catch {
        // skip unreadable records
      }
    }
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  return out
}

/** Loads active paid tiers (cached 60s per server instance) and applies them
 * to the listing data. Never throws: a storage hiccup just means no badges. */
export async function loadPaidTiers(): Promise<Record<string, PaidTier>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.map
  const map: Record<string, PaidTier> = {}
  try {
    for (const r of await listPaidTierRecords()) {
      if (r.active && r.space_slug && (r.tier === "featured" || r.tier === "premium")) {
        map[r.space_slug] = r.tier
      }
    }
  } catch {
    // keep going with whatever we have
  }
  cache = { at: Date.now(), map }
  setPaidTierOverrides(map)
  return map
}

export async function savePaidTier(record: Omit<PaidTierRecord, "updated_at">): Promise<void> {
  if (!hasBlob()) throw new Error("tier-store-not-configured")
  const safeSlug = record.space_slug.replace(/[^a-z0-9-]/gi, "").slice(0, 140)
  if (!safeSlug) throw new Error("invalid-slug")
  await put(`${PREFIX}${safeSlug}.json`, JSON.stringify({ ...record, space_slug: safeSlug, updated_at: new Date().toISOString() }), {
    access: "private",
    contentType: "application/json",
    addRandomSuffix: false,
    allowOverwrite: true,
  })
  cache = null
}

/** Finds the listing a subscription belongs to (used when Stripe tells us
 * about a renewal, failed payment or cancellation). */
export async function findBySubscription(subscriptionId: string): Promise<PaidTierRecord | null> {
  if (!subscriptionId) return null
  const all = await listPaidTierRecords()
  return all.find((r) => r.subscription_id === subscriptionId) ?? null
}

/** Marks the pages a listing appears on for a fresh render, so a new or
 * cancelled upgrade shows on the next visit. Route handlers only. */
export function refreshListingPages(slug: string): void {
  const found = getSpaceBySlug(slug)
  revalidatePath("/")
  revalidatePath("/spaces")
  revalidatePath(`/spaces/${slug}`)
  if (found?.space.city) revalidatePath(`/cities/${encodeURIComponent(found.space.city)}`)
}
