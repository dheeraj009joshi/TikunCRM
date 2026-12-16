"""
Backfill lead.language (EN/ES badge) from Meta Instant Form language.

Resolves each distinct form_id on leads via Meta Graph (page tokens),
detects en/es from form locale / field keys / form copy, then updates leads
in bulk per form_id.

Usage (from backend/):
  .venv/bin/python -m scripts.backfill_meta_lead_language --dry-run
  .venv/bin/python -m scripts.backfill_meta_lead_language
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
from collections import defaultdict
from pathlib import Path
from typing import Any, Dict, Optional

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.orm import sessionmaker

from app.db.database import get_engine_url_and_connect_args
from app.services.meta_insights_sync_service import META_GRAPH_BASE
from app.services.meta_lead_ingestion_service import (
    detect_language_from_form_payload,
    fetch_meta_form_language,
    get_assigned_pages,
)


def normalize_form_id(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    s = str(raw).strip()
    if s.lower().startswith("f:"):
        s = s[2:].strip()
    digits = "".join(ch for ch in s if ch.isdigit())
    return digits or None


def language_from_form_name(name: Optional[str]) -> Optional[str]:
    """Fallback when the Instant Form is no longer readable from Graph."""
    low = (name or "").strip().lower()
    if not low:
        return None
    if any(tok in low for tok in ("spanish", "español", "espanol", "es_la", "es-la")):
        return "es"
    if any(tok in low for tok in ("english", "en_us", "en-us")):
        return "en"
    return None


async def prefetch_form_languages() -> Dict[str, Dict[str, Any]]:
    """Load all Instant Forms from assigned Pages and detect language."""
    pages = await get_assigned_pages(force_refresh=True)
    out: Dict[str, Dict[str, Any]] = {}
    fields = (
        "id,name,locale,questions,thank_you_page,context_card,question_page_custom_headline"
    )
    async with httpx.AsyncClient(timeout=30.0) as client:
        for pinfo in pages.values():
            ptok = pinfo.get("access_token")
            if not ptok:
                continue
            url: Optional[str] = f"{META_GRAPH_BASE}/{pinfo['id']}/leadgen_forms"
            params: Optional[Dict[str, Any]] = {
                "fields": fields,
                "limit": 50,
                "access_token": ptok,
            }
            while url:
                resp = await client.get(url, params=params)
                params = None
                if resp.status_code != 200:
                    print(f"  warn: forms list failed for {pinfo.get('name')}: {resp.status_code}")
                    break
                payload = resp.json()
                for form in payload.get("data") or []:
                    fid = normalize_form_id(form.get("id"))
                    if not fid:
                        continue
                    language, source = detect_language_from_form_payload(form)
                    out[fid] = {
                        "language": language,
                        "locale": form.get("locale"),
                        "source": source,
                        "form_name": form.get("name"),
                        "page_name": pinfo.get("name"),
                    }
                url = (payload.get("paging") or {}).get("next")
    return out


async def run(dry_run: bool = False) -> None:
    print("=" * 60)
    print("BACKFILL META LEAD LANGUAGE (EN/ES badges)")
    print("=" * 60)
    print(f"Mode: {'DRY RUN' if dry_run else 'WRITE'}\n")

    print("Prefetching Instant Forms from assigned Pages…")
    form_langs = await prefetch_form_languages()
    print(f"  Cached {len(form_langs)} forms")
    for fid, info in sorted(form_langs.items(), key=lambda kv: (kv[1].get("form_name") or "")):
        print(
            f"  [{info['language']}] {info.get('form_name')!r} "
            f"locale={info.get('locale')} page={info.get('page_name')} id={fid}"
        )

    url, connect_args = get_engine_url_and_connect_args()
    engine = create_async_engine(url, echo=False, pool_pre_ping=True, connect_args=connect_args)
    Session = sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async with Session() as db:
        # Distinct form ids + optional form_name fallback from lead meta
        form_rows = (
            await db.execute(
                text(
                    """
                    SELECT REPLACE(
                             COALESCE(meta_data->>'meta_form_id', meta_data->>'form_id'),
                             'f:',
                             ''
                           ) AS fid,
                           MAX(COALESCE(meta_data->>'meta_form_name', meta_data->>'form_name')) AS form_name,
                           COUNT(*) AS n,
                           COUNT(*) FILTER (WHERE language IS DISTINCT FROM 'en') AS not_en,
                           COUNT(*) FILTER (WHERE language IS DISTINCT FROM 'es') AS not_es,
                           COUNT(*) FILTER (WHERE language IS NULL) AS null_lang
                    FROM leads
                    WHERE COALESCE(meta_data->>'meta_form_id', meta_data->>'form_id') IS NOT NULL
                    GROUP BY 1
                    ORDER BY 3 DESC
                    """
                )
            )
        ).mappings().all()

        print(f"\nDistinct form_ids on leads: {len(form_rows)}")

        resolved: Dict[str, Dict[str, Any]] = {}
        unknown_forms: Dict[str, int] = {}

        for row in form_rows:
            fid = normalize_form_id(row["fid"])
            if not fid:
                continue
            info = form_langs.get(fid)
            if not info:
                fetched = await fetch_meta_form_language(fid, None)
                if fetched.get("form_name") or fetched.get("source") not in ("default_es",):
                    info = fetched
                else:
                    name_guess = language_from_form_name(row["form_name"])
                    if name_guess:
                        info = {
                            "language": name_guess,
                            "locale": None,
                            "source": "form_name_fallback",
                            "form_name": row["form_name"],
                        }
                    else:
                        unknown_forms[fid] = int(row["n"])
                        continue
            if info.get("language") not in ("en", "es"):
                name_guess = language_from_form_name(info.get("form_name") or row["form_name"])
                if name_guess:
                    info = {**info, "language": name_guess, "source": "form_name_fallback"}
                else:
                    unknown_forms[fid] = int(row["n"])
                    continue
            resolved[fid] = info
            print(
                f"  form {fid}: → {info['language']} "
                f"({info.get('form_name') or row['form_name']!r}, {row['n']} leads, "
                f"null={row['null_lang']})"
            )

        changed = 0
        annotated = 0
        campaigns_updated = 0

        for fid, info in resolved.items():
            new_lang = info["language"]
            patch = {
                "meta_form_id": fid,
                "meta_form_language": new_lang,
                "meta_form_language_source": info.get("source") or "backfill",
            }
            if info.get("locale"):
                patch["meta_form_locale"] = info["locale"]
            if info.get("form_name"):
                patch["meta_form_name"] = info["form_name"]

            # Count how many need language change
            count_row = (
                await db.execute(
                    text(
                        """
                        SELECT
                          COUNT(*) FILTER (WHERE language IS DISTINCT FROM :lang) AS need_lang,
                          COUNT(*) AS total
                        FROM leads
                        WHERE REPLACE(
                                COALESCE(meta_data->>'meta_form_id', meta_data->>'form_id'),
                                'f:', ''
                              ) = :fid
                        """
                    ),
                    {"fid": fid, "lang": new_lang},
                )
            ).mappings().one()
            need_lang = int(count_row["need_lang"] or 0)
            total = int(count_row["total"] or 0)
            changed += need_lang
            annotated += total - need_lang

            if dry_run:
                continue

            await db.execute(
                text(
                    """
                    UPDATE leads
                    SET language = :lang,
                        meta_data = COALESCE(meta_data, '{}'::jsonb) || CAST(:patch AS jsonb),
                        updated_at = NOW()
                    WHERE REPLACE(
                            COALESCE(meta_data->>'meta_form_id', meta_data->>'form_id'),
                            'f:', ''
                          ) = :fid
                    """
                ),
                {"lang": new_lang, "patch": json.dumps(patch), "fid": fid},
            )
            print(f"  updated form {fid}: {total} leads → {new_lang} ({need_lang} language flips)")

        # Campaign badge follows the forms on its leads, same as those leads.
        camp_rows = (
            await db.execute(
                text(
                    """
                    SELECT campaign_mapping_id AS mid,
                           cm.language AS current_language,
                           REPLACE(
                             COALESCE(l.meta_data->>'meta_form_id', l.meta_data->>'form_id'),
                             'f:',
                             ''
                           ) AS fid,
                           COUNT(*) AS n
                    FROM leads l
                    JOIN campaign_mappings cm ON cm.id = l.campaign_mapping_id
                    WHERE l.campaign_mapping_id IS NOT NULL
                      AND COALESCE(l.meta_data->>'meta_form_id', l.meta_data->>'form_id') IS NOT NULL
                    GROUP BY 1, 2, 3
                    """
                )
            )
        ).mappings().all()

        camp_votes: Dict[Any, Dict[str, int]] = defaultdict(lambda: {"en": 0, "es": 0})
        camp_current: Dict[Any, str] = {}
        for row in camp_rows:
            fid = normalize_form_id(row["fid"])
            info = resolved.get(fid) if fid else None
            if not info or info.get("language") not in ("en", "es"):
                continue
            camp_votes[row["mid"]][info["language"]] += int(row["n"])
            camp_current[row["mid"]] = row["current_language"] or "es"

        for mid, votes in camp_votes.items():
            if votes["en"] == votes["es"]:
                continue
            new_lang = "en" if votes["en"] > votes["es"] else "es"
            if camp_current.get(mid) == new_lang:
                continue
            campaigns_updated += 1
            print(
                f"  campaign {mid}: {camp_current.get(mid)} → {new_lang} "
                f"(en={votes['en']} es={votes['es']})"
            )
            if dry_run:
                continue
            await db.execute(
                text(
                    """
                    UPDATE campaign_mappings
                    SET language = :lang, updated_at = NOW()
                    WHERE id = :mid
                    """
                ),
                {"lang": new_lang, "mid": mid},
            )
            await db.execute(
                text(
                    """
                    INSERT INTO campaign_change_logs (
                        id, campaign_mapping_id, category, scope, summary,
                        previous_value, new_value, reason, is_manual, effective_at, created_at
                    ) VALUES (
                        gen_random_uuid(), :mid, 'language', 'internal', :summary,
                        :prev, :new_lang, :reason, false, NOW(), NOW()
                    )
                    """
                ),
                {
                    "mid": mid,
                    "summary": (
                        f"Lead language changed from {(camp_current.get(mid) or 'es').upper()} "
                        f"to {new_lang.upper()} based on the linked form"
                    )[:255],
                    "prev": camp_current.get(mid),
                    "new_lang": new_lang,
                    "reason": "Backfill from Instant Form fields on existing leads",
                },
            )

        if not dry_run:
            await db.commit()

    await engine.dispose()

    print("\nResults:")
    print(f"  language changed: {changed}")
    print(f"  campaigns updated: {campaigns_updated}")
    print(f"  already correct (metadata stamped): {annotated}")
    print(f"  skipped (unknown form): {sum(unknown_forms.values())}")
    if unknown_forms:
        print("  unknown form_ids:")
        for fid, n in sorted(unknown_forms.items(), key=lambda kv: -kv[1]):
            print(f"    {fid}: {n} leads")
    print("Done.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Backfill Meta lead language badges")
    parser.add_argument("--dry-run", action="store_true", help="Report changes without writing")
    args = parser.parse_args()
    asyncio.run(run(dry_run=args.dry_run))
