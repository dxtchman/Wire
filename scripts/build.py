#!/usr/bin/env python3
"""Wire feed builder.

Fetches every feed in config.json, strips ads and junk, removes duplicate
stories, adds weather and optional AI summaries, and writes site/data.json.
Standard library only, so it runs anywhere Python 3.11+ does.

Env vars (all optional):
  PREV_DATA_URL  URL of the currently deployed data.json (reuses summaries)
  AI_API_KEY     key for the AI endpoint (GITHUB_TOKEN works for GitHub Models)
  AI_BASE_URL    overrides config ai.base_url (e.g. http://localhost:11434/v1 for Ollama)
  AI_MODEL       overrides config ai.model
  WIRE_CONFIG    path to config file (default: config.json next to repo root)
"""
from __future__ import annotations

import concurrent.futures as cf
import email.utils
import hashlib
import html
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = Path(os.environ.get("WIRE_CONFIG", ROOT / "config.json"))
OUT = ROOT / "site" / "data.json"
UA = "Mozilla/5.0 (compatible; WireNews/1.0; personal feed reader)"
NOW = datetime.now(timezone.utc)

NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "media": "http://search.yahoo.com/mrss/",
    "dc": "http://purl.org/dc/elements/1.1/",
}

JUNK_LINES = re.compile(
    r"^(advertisement|sponsored( content)?|read more|continue reading|related:?|"
    r"the post .* appeared first on .*|submitted by .*|\[link\]|\[comments\]|"
    r"follow us on .*|sign up for .*newsletter.*|subscribe .*|comments?)$",
    re.I,
)


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- fetching
def get(url: str, timeout=25, headers=None, data=None) -> bytes:
    req = urllib.request.Request(url, data=data, headers={"User-Agent": UA, **(headers or {})})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


# ---------------------------------------------------------------- html -> text
class TextAndImages(HTMLParser):
    BLOCK = {"p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "tr", "section", "article", "figure"}
    SKIP = {"script", "style", "noscript", "iframe", "figcaption", "aside", "form", "button", "svg"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.buf: list[str] = []
        self.images: list[str] = []
        self.skip = 0

    def flush(self):
        t = re.sub(r"\s+", " ", "".join(self.buf)).strip()
        if t:
            self.parts.append(t)
        self.buf = []

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self.skip += 1
        elif tag == "img":
            src = dict(attrs).get("src") or ""
            if src.startswith("https://"):
                self.images.append(src)
        if tag in self.BLOCK:
            self.flush()

    def handle_endtag(self, tag):
        if tag in self.SKIP and self.skip:
            self.skip -= 1
        if tag in self.BLOCK:
            self.flush()

    def handle_data(self, data):
        if not self.skip:
            self.buf.append(data)

    def result(self):
        self.flush()
        paras = [p for p in self.parts if not JUNK_LINES.match(p) and len(p) > 1]
        return paras, self.images


def html_to_text(s: str | None):
    if not s:
        return [], []
    p = TextAndImages()
    try:
        p.feed(s)
        p.close()
    except Exception:
        return [re.sub(r"<[^>]+>", " ", s).strip()], []
    return p.result()


# ---------------------------------------------------------------- parsing
def txt(el, path):
    found = el.find(path, NS)
    return (found.text or "").strip() if found is not None and found.text else ""


def parse_date(s: str):
    if not s:
        return None
    try:
        d = email.utils.parsedate_to_datetime(s)
    except Exception:
        try:
            d = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except Exception:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(timezone.utc)


def media_image(el):
    for path in ("media:content", "media:thumbnail", "media:group/media:content", "media:group/media:thumbnail"):
        for m in el.findall(path, NS):
            url = m.get("url", "")
            medium = m.get("medium", "image")
            if url.startswith("https://") and (medium == "image" or re.search(r"\.(jpe?g|png|webp|gif)", url, re.I)):
                return url
    for enc in el.findall("enclosure"):
        if enc.get("type", "").startswith("image") and enc.get("url", "").startswith("https://"):
            return enc.get("url")
    return ""


def parse_feed(raw: bytes, feed_name: str):
    root = ET.fromstring(raw)
    out = []
    if root.tag.endswith("rss") or root.find("channel") is not None:
        for it in root.iter("item"):
            src_el = it.find("source")
            source = (src_el.text or "").strip() if src_el is not None and src_el.text else feed_name
            out.append({
                "title": txt(it, "title"),
                "link": txt(it, "link"),
                "date": parse_date(txt(it, "pubDate") or txt(it, "dc:date")),
                "summary_html": txt(it, "description"),
                "content_html": txt(it, "content:encoded"),
                "image": media_image(it),
                "source": source,
            })
    else:  # Atom
        for it in root.findall("atom:entry", NS):
            link = ""
            for l in it.findall("atom:link", NS):
                if l.get("rel", "alternate") == "alternate":
                    link = l.get("href", "")
                    break
            out.append({
                "title": html.unescape(re.sub(r"<[^>]+>", "", txt(it, "atom:title"))),
                "link": link,
                "date": parse_date(txt(it, "atom:published") or txt(it, "atom:updated")),
                "summary_html": txt(it, "atom:summary"),
                "content_html": txt(it, "atom:content"),
                "image": media_image(it),
                "source": feed_name,
            })
    return out


# ---------------------------------------------------------------- cleanup
def norm_title(t: str) -> set[str]:
    t = re.sub(r"\s+[-–—|]\s+[^-–—|]{2,40}$", "", t.lower())  # drop " - Source" suffix
    words = re.findall(r"[a-z0-9]+", t)
    stop = {"the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with", "is", "at", "by", "from", "new", "its"}
    return {w for w in words if w not in stop}


def similar(a: set, b: set) -> bool:
    if not a or not b:
        return False
    return len(a & b) / len(a | b) >= 0.6


def clean_item(raw: dict, topic: str, feed_name: str, mutes: list[str], max_age: timedelta):
    title = html.unescape(raw["title"] or "").strip()
    link = raw["link"].strip()
    if not title or not link.startswith("http"):
        return None
    source = raw["source"] or feed_name
    # Google News titles end in " - Source"
    if source and title.endswith(" - " + source):
        title = title[: -len(source) - 3].strip()
    low = title.lower()
    if any(m in low for m in mutes):
        return None
    date = raw["date"] or NOW
    if NOW - date > max_age or date - NOW > timedelta(hours=6):
        return None

    body, imgs1 = html_to_text(raw["content_html"])
    summ, imgs2 = html_to_text(raw["summary_html"])
    if "news.google.com" in link:
        summ = []  # Google News descriptions are just a list of links
    body = [p for p in body if p.lower() != low]
    summ = [p for p in summ if p.lower() != low]
    excerpt = " ".join(summ or body)[:320].strip()
    if len(" ".join(summ or body)) > 320:
        excerpt = excerpt.rsplit(" ", 1)[0] + "…"
    words, kept = 0, []
    for p in body:
        if words > 1600:
            break
        kept.append(p)
        words += len(p.split())
    image = raw["image"] or (imgs1[0] if imgs1 else "") or (imgs2[0] if imgs2 else "")
    return {
        "id": hashlib.sha1(link.encode()).hexdigest()[:12],
        "topic": topic,
        "title": title,
        "link": link,
        "source": source,
        "feed": feed_name,
        "published": date.isoformat(timespec="minutes"),
        "image": image,
        "excerpt": excerpt,
        "body": kept if words > 120 else [],
        "also": [],
    }


# ---------------------------------------------------------------- weather
def weather(loc: dict):
    if not loc:
        return None
    hdr = {"User-Agent": "Wire personal news app (github actions)", "Accept": "application/geo+json"}
    try:
        pt = json.loads(get(f"https://api.weather.gov/points/{loc['lat']:.4f},{loc['lon']:.4f}", headers=hdr))
        fc = json.loads(get(pt["properties"]["forecast"], headers=hdr))
        periods = [
            {"name": p["name"], "temp": p["temperature"], "unit": p["temperatureUnit"],
             "short": p["shortForecast"], "wind": p.get("windSpeed", ""), "day": p["isDaytime"]}
            for p in fc["properties"]["periods"][:6]
        ]
        al = json.loads(get(f"https://api.weather.gov/alerts/active?point={loc['lat']:.4f},{loc['lon']:.4f}", headers=hdr))
        alerts = [
            {"event": f["properties"]["event"], "headline": f["properties"].get("headline") or "",
             "severity": f["properties"].get("severity", "")}
            for f in al.get("features", [])[:3]
        ]
        return {"place": loc.get("name", ""), "periods": periods, "alerts": alerts}
    except Exception as e:
        log("weather failed:", e)
        return None


# ---------------------------------------------------------------- AI
def ai_call(cfg: dict, prompt: str) -> dict | None:
    key = os.environ.get("AI_API_KEY", "")
    base = os.environ.get("AI_BASE_URL") or cfg.get("base_url", "")
    model = os.environ.get("AI_MODEL") or cfg.get("model", "")
    if not (cfg.get("enabled") and base and model):
        return None
    if not key and "localhost" not in base and "127.0.0.1" not in base:
        return None
    body = json.dumps({
        "model": model,
        "temperature": 0.2,
        "messages": [
            {"role": "system", "content": "You write tight, neutral news summaries. Reply with JSON only."},
            {"role": "user", "content": prompt},
        ],
    }).encode()
    hdr = {"Content-Type": "application/json"}
    if key:
        hdr["Authorization"] = f"Bearer {key}"
    raw = b""
    try:
        raw = get(base.rstrip("/") + "/chat/completions", timeout=90, headers=hdr, data=body)
        text = json.loads(raw)["choices"][0]["message"]["content"]
        m = re.search(r"\{.*\}", text, re.S)
        if not m:
            log("AI reply had no JSON:", text[:200])
        return json.loads(m.group(0)) if m else None
    except urllib.error.HTTPError as e:
        log(f"AI call failed: HTTP {e.code} from {base} ({model}):", e.read()[:300].decode("utf-8", "replace"))
    except Exception as e:
        log(f"AI call failed ({base}, {model}): {e}; reply started with:", raw[:200].decode("utf-8", "replace"))
    return None


def summarize_items(cfg: dict, items: list[dict]):
    """One-line summaries for new items, in batches of 20."""
    todo = [it for it in items if not it.get("summary")][: int(cfg.get("max_new_per_run", 40))]
    for start in range(0, len(todo), 20):
        batch = todo[start:start + 20]
        lines = []
        for i, it in enumerate(batch):
            ctx = (it["excerpt"] or " ".join(it["body"]))[:700]
            lines.append(f"[{i}] {it['title']} ({it['source']})\n{ctx}")
        prompt = (
            "For each numbered story, write ONE plain sentence (max 30 words) saying what actually "
            "happened and why it matters. No hype, no clickbait, don't repeat the headline word for word. "
            "If there's too little info, summarize the headline plainly.\n"
            'Return {"s": {"0": "...", "1": "..."}}\n\n' + "\n\n".join(lines)
        )
        res = ai_call(cfg, prompt)
        if not res:
            return
        for k, v in (res.get("s") or {}).items():
            try:
                batch[int(k)]["summary"] = str(v).strip()[:300]
            except (ValueError, IndexError):
                pass
        time.sleep(4)


def make_briefs(cfg: dict, topics: list[dict], items: list[dict], prev: dict):
    heads, sig = {}, {}
    for t in topics:
        top = [it for it in items if it["topic"] == t["id"]][:12]
        heads[t["id"]] = [f"- {it['title']} ({it['source']})" for it in top]
        sig[t["id"]] = hashlib.sha1("|".join(it["id"] for it in top[:8]).encode()).hexdigest()[:10]
    old = prev.get("briefs") or {}
    if old and all((old.get(k) or {}).get("sig") == sig[k] for k in sig):
        return old
    sections = "\n\n".join(f"## {tid}\n" + "\n".join(h) for tid, h in heads.items() if h)
    prompt = (
        "Here are today's top headlines grouped by topic id. For each topic, write 2-4 short bullets "
        "(max 22 words each) covering the biggest stories. Merge duplicates. Plain, specific, no filler.\n"
        'Return {"<topic id>": ["bullet", ...], ...}\n\n' + sections
    )
    res = ai_call(cfg, prompt)
    if not res:
        return {k: v for k, v in old.items() if k in sig}  # keep last good brief
    return {k: {"sig": sig[k], "bullets": [str(b)[:200] for b in v][:4]}
            for k, v in res.items() if k in sig and isinstance(v, list)}


# ---------------------------------------------------------------- main
def load_prev() -> dict:
    url = os.environ.get("PREV_DATA_URL")
    if url:
        try:
            return json.loads(get(url, timeout=20))
        except Exception as e:
            log("no previous data from", url, "-", e)
    if OUT.exists():
        try:
            return json.loads(OUT.read_text())
        except Exception:
            pass
    return {}


def main():
    cfg = json.loads(CONFIG.read_text())
    mutes = [m.lower() for m in cfg.get("mute", [])]
    max_age = timedelta(days=cfg.get("max_age_days", 4))
    prev = load_prev()
    prev_by_id = {it["id"]: it for it in prev.get("items", [])}

    jobs = [(t["id"], f) for t in cfg["topics"] for f in t["feeds"]]
    status = []
    items: list[dict] = []

    def work(job):
        tid, f = job
        t0 = time.time()
        try:
            raws = parse_feed(get(f["url"]), f["name"])
            got = [c for r in raws if (c := clean_item(r, tid, f["name"], mutes, max_age))]
            if raws and not got:
                d = raws[0]
                log(f"    {f['name']}: {len(raws)} entries, all filtered; first: {d['title'][:60]!r} date={d['date']} link={d['link'][:60]!r}")
            elif not raws:
                log(f"    {f['name']}: feed parsed but had no entries")
            return tid, f, got, None, time.time() - t0
        except Exception as e:
            return tid, f, [], str(e)[:160], time.time() - t0

    with cf.ThreadPoolExecutor(max_workers=8) as ex:
        for tid, f, got, err, dt in ex.map(work, jobs):
            status.append({"topic": tid, "name": f["name"], "ok": err is None, "count": len(got), "error": err})
            log(f"{'ok ' if err is None else 'ERR'} {tid:7} {f['name']:24} {len(got):3} items {dt:4.1f}s {err or ''}")
            items.extend(got)

    # carry over AI summaries and first-seen times
    for it in items:
        old = prev_by_id.get(it["id"])
        if old:
            it["summary"] = old.get("summary", "")
            it["first_seen"] = old.get("first_seen", it["published"])
        else:
            it["first_seen"] = NOW.isoformat(timespec="minutes")

    # newest first, then fold duplicate stories together (per topic)
    items.sort(key=lambda x: x["published"], reverse=True)
    kept: list[dict] = []
    sigs: list[tuple[str, set]] = []
    for it in items:
        s = norm_title(it["title"])
        dup = next((k for k, (tid, ks) in zip(kept, sigs) if tid == it["topic"] and similar(s, ks)), None)
        if dup:
            if it["source"] != dup["source"] and it["source"] not in [a["source"] for a in dup["also"]]:
                dup["also"].append({"source": it["source"], "link": it["link"]})
            if not dup["body"] and it["body"]:
                dup["body"], dup["image"] = it["body"], dup["image"] or it["image"]
            continue
        kept.append(it)
        sigs.append((it["topic"], s))

    per = int(cfg.get("max_per_topic", 90))
    final = []
    for t in cfg["topics"]:
        final.extend([it for it in kept if it["topic"] == t["id"]][:per])

    ai_cfg = cfg.get("ai", {})
    summarize_items(ai_cfg, final)
    briefs = make_briefs(ai_cfg, cfg["topics"], final, prev)

    data = {
        "title": cfg.get("site_title", "Wire"),
        "generated": NOW.isoformat(timespec="minutes"),
        "topics": [{"id": t["id"], "name": t["name"]} for t in cfg["topics"]],
        "weather": weather(cfg.get("location")),
        "briefs": briefs,
        "feeds": status,
        "items": final,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")))
    ok = sum(s["ok"] for s in status)
    log(f"wrote {OUT} — {len(final)} stories, {ok}/{len(status)} feeds ok, "
        f"{sum(1 for i in final if i.get('summary'))} summarized")


if __name__ == "__main__":
    main()
