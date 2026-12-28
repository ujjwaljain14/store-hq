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

## Load test: place test orders on your own store
The **Load test** tab places test COD orders through your product pages' own forms, to see how the store copes.
It can test several pages at once, and sends the orders in small batches so it uses few GitHub minutes.

How it works: **Start test** saves the test in your **data repo** and sends the first batch. After that a GitHub Actions job
wakes every 2, 3 or 4 hours, sends each page its next few orders, saves the results and closes.
Orders go in rounds: one on each page in turn, then a wait of 30 seconds to 2 minutes, then the next round. When nothing is pending the job turns its own
schedule off, so it uses no minutes between tests. The orders are placed in a normal (not headless) Chrome on a virtual screen.

Setup: open the tab and click **Install**. The token needs the same permissions as Reels.
Install copies the files in `loadtest/` to the data repo, which must be **private**. Your lists live there and updates never overwrite them:

| File | What it holds | How it's used |
|---|---|---|
| `loadtest/phones.txt` | your phone numbers, separated by commas | in turn |
| `loadtest/names.txt` | 600 names, one per line | picked at random |
| `loadtest/addresses.csv` | 500 rows of `address,pincode,city,state` | in turn, from a random row |
| `loadtest/landmarks.txt` | 50 landmarks, one per line | picked at random, if the form has a landmark field |

State and city must be spelled as in the form's own lists. The flat and house details are made up; pincodes, cities and states are real.

- **Check forms** fills in each page's form without ordering. Run it first.
- The tab shows about how many of the 2,000 free minutes a test will use before you start it.
- Every order gets a new Chrome: it opens the page, orders and closes before the next one.
- A page is dropped from the test if its first order fails, or 3 in a row. The other pages carry on.
- **Order summary by page** lists every order from every test, grouped by product page, with a CSV of them all. It loads only when you click **Show summary**.
- **Stop** ends a test before its next order. GitHub's timer can be some minutes late, and batches also go out at night.
- Pending tests are in `loadtest/tests/` and results in `loadtest/results/`. The orders look like ordinary ones, so use the results to cancel them in Shopify, and don't ship them.
- Ad and analytics tags are blocked during the test, so test orders don't count as sales in your ad accounts.

**Never put real phone numbers in this repo's `loadtest/phones.txt`** if the repo is public. It's only an empty starter.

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
