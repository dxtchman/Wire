# Wire

Andy's ad-free news feed: Tech & Linux, Gaming (Hytale), Des Moines, and Music & Festivals.
Every 2 hours a GitHub Action pulls the feeds, removes ads, junk and duplicate stories,
adds AI summaries and Des Moines weather, then publishes the app to GitHub Pages.
No server, no account, no tracking.

## Setup (about 5 minutes)

1. Create a **public** repo on GitHub, e.g. `dxtchman/wire` (Pages is free on public repos).
2. Upload everything in this folder, including the hidden `.github` folder, to the `main` branch.
   From your PC:
   ```bash
   cd wire
   git init -b main && git add . && git commit -m "Wire"
   git remote add origin git@github.com:dxtchman/wire.git
   git push -u origin main
   ```
3. In the repo, open **Settings → Pages** and set **Source** to **GitHub Actions**.
4. Open the **Actions** tab, pick **Update news**, and click **Run workflow** (the push in step 2 also starts a run).
5. When it goes green, open `https://dxtchman.github.io/wire/` on your S25 Ultra.
   In Chrome, tap ⋮ → **Add to Home screen** → **Install** and it opens like a normal app, even offline.

## Personalizing

**On your phone (saved just on that device):** tap the sliders icon.
- **Follow** words (e.g. `Hytale`, `Plasma`, `Excision`). Matching stories jump to the top of For you.
- **Mute** words. Matching stories never show up.
- Turn sources on or off, hide stories you've read, change text size, turn AI summaries on or off.
- In any story you can **Save** it, **Hide** that publisher, or mute a word.

**For everyone (edit `config.json`):**
- `topics[].feeds`: add or remove any RSS/Atom feed. For a site with no feed, use a Google News search feed:
  `https://news.google.com/rss/search?q=YOUR+WORDS+when:7d&hl=en-US&gl=US&ceid=US:en`
  (`q=site:example.com` works too).
- `mute`: words dropped before anything reaches the app (deals, sponsored posts, etc.).
- `location`: the weather location (NWS, US only).
- To add a whole new topic, add a block with a new `id` and `name`. A new tab shows up automatically.

If a feed breaks, it shows in red under **Sources** in the app and in the Action log. Swap the URL in `config.json`.

## AI summaries

Summaries are off until you connect an AI service, and the app works fine without them
(it shows each article's teaser instead). Any OpenAI-compatible API works. Add these repo secrets
under **Settings → Secrets and variables → Actions**:

| Secret | Example |
| --- | --- |
| `AI_BASE_URL` | `https://api.openai.com/v1` |
| `AI_API_KEY` | your key |
| `AI_MODEL` | `gpt-4.1-mini` |

Each run makes about 3 requests (≈36 a day). If the AI is down or over its limit, the app keeps working.

**Your own local LLM (once the home server is built):** GitHub's cloud can't reach your house, so install a
[self-hosted runner](https://docs.github.com/en/actions/hosting-your-own-runners) on the server,
change `runs-on: ubuntu-latest` to `runs-on: self-hosted` in `.github/workflows/build.yml`, and set
`AI_BASE_URL` to `http://localhost:11434/v1` (Ollama) with `AI_MODEL` set to your model, such as `qwen3:32b`. No key needed.

## Files

| Path | What it does |
| --- | --- |
| `config.json` | Topics, feeds, muted words, weather location, AI settings |
| `scripts/build.py` | Fetches and cleans feeds and writes `site/data.json` (Python standard library only) |
| `site/` | The web app (HTML/CSS/JS, offline service worker, install manifest) |
| `.github/workflows/build.yml` | Runs the builder every 2 hours and deploys to Pages |

Run the builder locally with `python3 scripts/build.py`, then `cd site && python3 -m http.server`.

**Heads-up:** GitHub pauses scheduled workflows in a public repo after 60 days with no commits.
It emails you first. Any commit, or clicking **Enable workflow**, turns it back on.
