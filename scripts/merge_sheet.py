#!/usr/bin/env python3
"""Merge the "Ready to publish" tab of the Huddle coworking research sheet
(Huddle_Coworking_Directory_v3.xlsx, Dec 2026) into the served directory.

Usage:
    python3 scripts/merge_sheet.py path/to/Huddle_Coworking_Directory_v3.xlsx

What it does (idempotent; re-running adds nothing new):
  * Keeps every current listing, its id and its slug (no links break).
  * A sheet row that matches a current listing (same state + city and a
    clearly similar name, or the same website) only FILLS IN what the
    listing is missing: street address, map pin, phone, website,
    description, and the new link fields. Nothing current is overwritten
    except a city-centre map pin, which the sheet's exact pin replaces.
  * A sheet row that is ambiguous against several current listings
    (e.g. a generic "WeWork <city>" row) is left out as a likely duplicate.
  * Everything else is added as a new listing with a new id and slug.
  * Rows without a city, or matching a listing deleted earlier as junk or
    closed (rebuild_served.DELETED_OSM_KEYS), are left out.

Never published (stays in the sheet only): emails (repo PII rule: the public
set carries email = null), staff/rep names, Google ratings and review counts,
Google Maps links, and third-party image URLs. Sheet descriptions that were
only templated ("Coworking space in X, ST.") are blanked: never fabricated.

Writes public/data/directory.json and public/data/stats.json, and prints a
summary. Requires openpyxl.
"""
import json
import os
import re
import sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import rebuild_served as rs  # noqa: E402

ROOT = os.path.dirname(HERE)
MATCHED = []  # (sheet name, city, state, listing name, listing city)
SKIPPED = []  # (reason, sheet name, city, state, detail) for the summary
DATA = os.path.join(ROOT, "public", "data")

STATE_NAMES = {
    "alabama", "alaska", "arizona", "arkansas", "california", "colorado",
    "connecticut", "delaware", "florida", "georgia", "hawaii", "idaho",
    "illinois", "indiana", "iowa", "kansas", "kentucky", "louisiana", "maine",
    "maryland", "massachusetts", "michigan", "minnesota", "mississippi",
    "missouri", "montana", "nebraska", "nevada", "hampshire", "jersey",
    "mexico", "york", "carolina", "dakota", "ohio", "oklahoma", "oregon",
    "pennsylvania", "rhode", "island", "tennessee", "texas", "utah",
    "vermont", "virginia", "washington", "west", "wisconsin", "wyoming",
    "new", "north", "south", "district", "columbia", "dc",
}
GENERIC = {
    "coworking", "cowork", "co", "working", "work", "workspace", "workspaces",
    "space", "office", "offices", "the", "and", "of", "at", "a", "in",
    "center", "centre", "business", "suites", "suite", "executive",
    "private", "shared", "meeting", "rooms", "room", "virtual", "rentals",
    "rental", "flexible", "flex", "st", "saint", "fl", "floor", "llc", "inc",
}
TEMPLATE_DESC = re.compile(
    r"^(Coworking space|Private offices and executive suites|Business center|"
    r"Makerspace|Virtual office provider|Business networking organization|"
    r"Workspace) in .*, [A-Z]{2}( \(.* location\))?\.$"
)


def city_key(c):
    c = (c or "").lower().strip()
    c = re.sub(r"^(st\.?|ste\.?)\s+", "saint ", c)
    c = re.sub(r"^(ft\.?)\s+", "fort ", c)
    c = re.sub(r"^(mt\.?)\s+", "mount ", c)
    return re.sub(r"[^a-z0-9]", "", c)


def tokens(name, city=""):
    t = set(rs.norm_name(name).split())
    t -= GENERIC | STATE_NAMES
    t -= set(rs.norm_name(city).split())
    return t


def url_key(u):
    u = (u or "").strip().lower()
    u = re.sub(r"^https?://", "", u)
    u = re.sub(r"^www\.", "", u)
    u = u.split("#")[0].split("?")[0].rstrip("/")
    return u


def clean_url(u):
    u = (u or "").strip()
    return u if re.match(r"^https?://[^\s]+$", u) and len(u) < 500 else ""


BRANDS = {
    "regus", "spaces", "wework", "industrious", "hq", "venture", "lucid",
    "premier", "expansive", "evolution", "pipeline", "carr", "workbar",
    "quest", "davinci", "servcorp", "convene", "novel", "serendipity",
    "cohatch", "kettlespace", "intelligent", "staache", "mindspace",
}
MATCH = 0.6  # minimum similarity to treat a sheet row as a current listing


def score(a, b):
    if not a or not b:
        return 0.0
    if (a & BRANDS) != (b & BRANDS):
        return 0.0  # different operators (e.g. Regus vs WeWork in one building)
    inter = len(a & b)
    if not inter:
        return 0.0
    jac = inter / len(a | b)
    contain = inter / min(len(a), len(b))
    if min(len(a), len(b)) == 1:
        return jac  # one-word names: only a close match counts
    return max(jac, 0.85 * contain)


def load_ready(path):
    import openpyxl
    wb = openpyxl.load_workbook(path, read_only=True)
    ws = wb["Ready to publish"]
    it = ws.iter_rows(values_only=True)
    head = next(it)
    return [dict(zip(head, r)) for r in it if any(r)]


def main(xlsx):
    served = json.load(open(os.path.join(DATA, "directory.json"), encoding="utf-8"))
    recs = [rs.to_internal(r) for r in served]

    by_id = {r["id"]: r for r in recs}
    by_place = defaultdict(list)
    by_url = defaultdict(list)
    for r in recs:
        by_place[(r["st"], city_key(r["c"]))].append(r)
        if r["w"]:
            by_url[(r["st"], url_key(r["w"]))].append(r)
    # canonical spelling per city key (keeps one city page per city)
    spelling = {}
    for r in recs:
        spelling.setdefault((r["st"], city_key(r["c"])), Counter())[r["c"]] += 1

    taken = {r["slug"] for r in recs}
    next_id = max(r["id"] for r in recs) + 1
    seen_new = set()
    c = Counter()
    merged_ids = set()
    new_records = []

    rows = load_ready(xlsx)
    c["sheet_ready_rows"] = len(rows)
    # name collisions inside one city: show the street so users can tell them apart
    name_city = Counter((r["Space name"], r["City"], r["State"]) for r in rows)

    # pass 1: prepare each row and find the current listings it clearly matches
    prepared = []
    for row in rows:
        st = (row["State"] or "").strip().upper()
        city = (row["City"] or "").strip()
        name = (row["Space name"] or "").strip()
        if not (st and city and name):
            c["skipped_no_city"] += 1
            SKIPPED.append(("no_city", name, city, st, row["Full address"]))
            continue
        if rs.norm_name(name) + "|" + rs.norm_name(city) in rs.DELETED_OSM_KEYS:
            c["skipped_deleted_before"] += 1
            continue
        ck = city_key(city)
        if (st, ck) in spelling:
            city = spelling[(st, ck)].most_common(1)[0][0]
        website = clean_url(row["Website"])
        desc = (row["Description"] or "").strip()
        if TEMPLATE_DESC.match(desc):
            desc = ""
        lat, lng = row["Latitude"], row["Longitude"]
        lat = float(lat) if lat not in (None, "") else None
        lng = float(lng) if lng not in (None, "") else None
        fill = {
            "address": (row["Full address"] or "").strip(),
            "phone": rs.valid_phone(str(row["Phone"] or "")),
            "w": website,
            "d": desc[:400],
            "signup_url": clean_url(row["Sign-up / join link"]),
            "tour_url": clean_url(row["Book a tour link"]),
            "pricing_url": clean_url(row["Pricing page"]),
            "events_url": clean_url(row["Events link"]),
        }
        toks = tokens(name, city)
        cands = {}
        for r in by_place.get((st, ck), []):
            sc = score(toks, tokens(r["n"], r["c"]))
            if sc > 0:
                cands[r["id"]] = sc
        if website:
            # same website in the same city with some name overlap (a shared
            # brand homepage across cities is not enough)
            for r in by_url.get((st, url_key(website)), []):
                rt = tokens(r["n"], r["c"])
                jac = len(toks & rt) / len(toks | rt) if toks | rt else 0
                if city_key(r["c"]) == ck and (toks & rt or jac >= 0.5):
                    cands[r["id"]] = max(cands.get(r["id"], 0), 1.0)
        strong = sorted(((sc, i) for i, sc in cands.items() if sc >= MATCH), reverse=True)
        target = None
        if len(strong) == 1 or (len(strong) > 1 and strong[0][0] >= 1.0 > strong[1][0]):
            target = strong[0][1]
        elif len(strong) > 1:
            c["skipped_ambiguous_duplicate"] += 1
            SKIPPED.append(("ambiguous", name, city, st, [by_id[i]["n"] for _, i in strong]))
            continue
        if not strong and toks and any(
                toks <= tokens(r["n"], r["c"]) and not (toks ^ tokens(r["n"], r["c"])) & BRANDS
                for r in by_place.get((st, ck), [])):
            # e.g. a generic "WeWork Office Space & Coworking" row in a city that
            # already lists "WeWork 33 Arch St": says nothing new, likely a duplicate
            c["skipped_likely_duplicate"] += 1
            SKIPPED.append(("duplicate", name, city, st, "subset of a current listing name"))
            continue
        prepared.append(dict(row=row, st=st, city=city, ck=ck, name=name, toks=toks,
                             fill=fill, lat=lat, lng=lng, target=target))

    # pass 2: a current listing claimed by several rows (e.g. a bare
    # "Industrious" listing vs eight Industrious locations) is filled only from
    # a row with exactly its name; the other rows are new locations if their
    # names say something more, otherwise likely duplicates.
    claims = defaultdict(list)
    for p in prepared:
        if p["target"] is not None:
            claims[p["target"]].append(p)
    for tid, ps in claims.items():
        if len(ps) == 1:
            continue
        lt = tokens(by_id[tid]["n"], by_id[tid]["c"])
        exact = [p for p in ps if p["toks"] == lt]
        keep = exact[0] if exact else None
        for p in ps:
            if p is keep:
                continue
            row = p["row"]
            same_name_rows = name_city[(row["Space name"], row["City"], row["State"])]
            if p["toks"] <= lt and same_name_rows == 1:
                p["target"] = "dup"
            else:
                p["target"] = None  # another location (its own street/name)

    for p in prepared:
        row, st, city, ck, name = p["row"], p["st"], p["city"], p["ck"], p["name"]
        fill, lat, lng = p["fill"], p["lat"], p["lng"]
        if p["target"] == "dup":
            c["skipped_likely_duplicate"] += 1
            SKIPPED.append(("duplicate", name, city, st, ""))
            continue
        if p["target"] is not None:
            r = by_id[p["target"]]
            changed = False
            for k, v in fill.items():
                if v and not r.get(k):
                    r[k] = v
                    changed = True
            if lat is not None and lng is not None and (row["Google Maps link"] or row["OpenStreetMap link"]):
                if r.get("lat") != lat or r.get("lng") != lng:
                    r["lat"], r["lng"] = lat, lng
                    changed = True
            c["matched_current_listing"] += 1
            c["current_listing_filled_in"] += int(changed)
            MATCHED.append((name, city, st, r["n"], r["c"]))
            continue

        # --- new listing ---
        display = name
        if name_city[(row["Space name"], row["City"], row["State"])] > 1 and row["Street address"]:
            street = str(row["Street address"]).strip()
            if street.lower() not in name.lower():
                display = f"{name} - {street}"
        key = (rs.norm_name(display), ck, st)
        if key in seen_new:
            c["skipped_duplicate_in_sheet"] += 1
            continue
        seen_new.add(key)
        rec = {
            "id": next_id,
            "n": display,
            "c": city,
            "st": st,
            "w": fill["w"],
            "d": fill["d"],
            "a": [],
            "lat": lat,
            "lng": lng,
            "phone": fill["phone"],
            "featured": False,
            "address": fill["address"],
            "signup_url": fill["signup_url"],
            "tour_url": fill["tour_url"],
            "pricing_url": fill["pricing_url"],
            "events_url": fill["events_url"],
            "from_osm": bool(row["OpenStreetMap link"]) and not row["Google Maps link"],
        }
        rec["slug"] = rs.make_slug(display, city, taken)
        next_id += 1
        new_records.append(rec)
        c["added_new"] += 1
        c["added_new_osm_sourced"] += int(rec["from_osm"])

    recs.extend(new_records)
    for r in recs:
        rs.blank_expanded_schema(r)
    # brand-level pricing/programs, as the main pipeline does (source="brand")
    c["brand_priced"] = rs.apply_brand_pricing(recs)
    c["brand_programs"] = rs.apply_brand_programs(recs)

    recs.sort(key=lambda x: x["id"])
    out = [rs.to_public(r) for r in recs]
    rs.save_json(os.path.join(DATA, "directory.json"), out)
    rs.save_json(os.path.join(DATA, "stats.json"), rs.build_stats(recs))
    c["listings_after"] = len(out)
    c["states_after"] = len({r["state"] for r in out})
    print(json.dumps(c, indent=1))
    if os.environ.get("MERGE_REPORT"):
        rs.save_json(os.environ["MERGE_REPORT"], {"skipped": SKIPPED, "matched": MATCHED})


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
