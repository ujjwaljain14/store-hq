# Store HQ

A product dashboard for your store. It's one static page: no server and no database.
All data lives in `data/store.json` in your GitHub repo, and every **Save** is a git commit.

## Setup (one time, about 10 minutes)

### 1. Create the repo
- On GitHub, create a new **private** repo, e.g. `store-hq`.
- Tick **"Add a README"** so the repo isn't empty. The app needs a branch to commit to.
- Upload `index.html` to the root of the repo.

### 2. Turn on GitHub Pages
- Repo → **Settings → Pages** → Source: *Deploy from a branch* → Branch: `main` / `(root)` → Save.
- After about 1 minute your site is live at `https://<your-username>.github.io/store-hq/`.

> **Note:** with a private repo, GitHub Pages needs a paid plan (GitHub Pro, about $4/month).
> On the free plan you have two options:
> - **Two repos:** put `index.html` in a *public* repo (e.g. `store-hq-site`) with Pages on, and keep the data
>   in a *private* repo (e.g. `store-hq-data`). In the app's Settings, enter the **private data repo**. The public
>   page contains only code, no data.
> - Or host the same `index.html` free on **Cloudflare Pages / Netlify**, which can deploy from private repos.

### 3. Create a token (this is how the page saves to GitHub)
- GitHub → your avatar → **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**
- **Repository access:** *Only select repositories* → pick your data repo.
- **Permissions → Repository permissions → Contents: Read and write.** Nothing else is needed.
- Set an expiry (e.g. 1 year) and copy the token (`github_pat_...`).

### 4. Connect
- Open your site → **Settings** → enter your username, the repo name, branch `main`, path `data/store.json`, and the token.
- Click **Test connection**, then **Connect & load**.
- Hit **Save** once. This creates `data/store.json` in the repo.

On every other device (phone, laptop), do step 4 once. The token is stored only in that browser.

## Daily use
- **Products tab:** a Pipeline → Live → Stopped board. Drag cards between columns or use the → buttons.
- **Product page:** listing link, listing price, selling price, product pages, notes, and a unit-economics calculator.
- **Angles:** each angle has a title, ideation, hook, body and CTA, plus a status (Idea / Testing / Winning / Paused / Killed).
- **Accounts tab:** your money manager. Log every amount you add to your Meta account (or any other expense) as **Added / spent**,
  and every payout or refund that comes back as **Credited**. You get a net position, a 6-month chart, breakdowns by category,
  and an editable ledger grouped by month (filter by type, month or category, search notes, export CSV). It's saved in the same `data/store.json`.
- **Save** (or Ctrl/Cmd + S) commits to GitHub. Unsaved edits survive a page refresh.
- If you saved from another device in between, you'll be asked whether to keep yours or load theirs.
- **History / undo:** Settings → "View change history on GitHub". Every save is a commit you can revert.
- **Reels tab:** paste Instagram links and download them all at once (setup below).

## Reels: download Instagram reels in bulk
The **Reels** tab downloads many Instagram reels and Facebook videos or Ad Library ads (`facebook.com/ads/library/?id=…`) at once. Mix any links in the one box; the right downloader is picked per link. Paste the links, hit **Download all**, and
about 30–60 seconds later the videos appear on the page, ready to save. On a phone, **Save all** opens the
share sheet so you can save them straight to Photos.

How it works: the page starts a GitHub Actions job in your **data repo**. The job downloads the videos with
[yt-dlp](https://github.com/yt-dlp/yt-dlp) and pushes them to a temporary `reels-…` branch. The page fetches
them and deletes the branch. Nothing is added to `main` apart from the workflow file itself.

One-time setup (the Reels tab walks you through it):
1. **Token permissions:** edit your fine-grained token and add **Actions: Read and write** and
   **Workflows: Read and write** (keep *Contents: Read and write*). The token value doesn't change.
2. **Install the downloader:** click *Install downloader* in the Reels tab. It adds
   `.github/workflows/storehq-reels.yml` to the data repo. If you'd rather not give the token the
   *Workflows* permission, use *Copy the file* and create it on GitHub by hand.
3. **Instagram login (strongly recommended):** Instagram blocks most logged-out downloads from GitHub's servers.
   In a browser logged in to Instagram, export your instagram.com cookies (e.g. with the *Get cookies.txt LOCALLY*
   extension). Add the whole text as a repository secret named `IG_COOKIES` in the data repo
   (Settings → Secrets and variables → Actions). A spare account is safest. Refresh the secret when downloads
   start failing with login errors.

Each batch uses about 1 minute of Actions time (private repos get 2,000 free minutes a month).
Only download reels you have the right to use.

## Calculator logic

| Line | Formula |
|---|---|
| Ad spend | orders × CAC |
| Total revenue | orders × AOV |
| Delivered orders | orders × delivery % |
| RTO orders | orders − delivered |
| Delivered revenue | delivered × AOV |
| COGS | delivered × COGS per unit |
| Shipping | **Aggregator:** ₹0 (included in RTO charge). **Self-ship:** shipping/order × all dispatched orders (or delivered only, your choice) |
| RTO cost | RTO orders × RTO cost per order |
| Packaging | orders × packaging per order |
| **Net profit** | delivered revenue − ad spend − COGS − shipping − RTO cost − packaging |
| ROI | net profit ÷ ad spend |
| Profit before ads | net profit + ad spend |
| Break-even CAC | the highest CAC at which you still don't lose money (at the current delivery %) |
| Break-even delivery % | the lowest delivery % at which you still don't lose money (at the current CAC) |

If AOV or COGS is left blank on a product, the calculator uses the selling price and listing price.

## Adding features later
Everything is in `index.html` (plain HTML/CSS/JS, no build step). Edit it, commit, and Pages redeploys in about a minute.
Your data file is never touched by code changes.
