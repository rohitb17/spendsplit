# SpendSplit

Track spending across all your credit cards. Split shared expenses.  
100% client-side — your data never leaves your browser.

## Quick Start (Test Locally)

### Prerequisites
- **Node.js** v18+ → [Download here](https://nodejs.org)
- That's it. No database, no API keys, no accounts.

### Steps

```bash
# 1. Clone or unzip this project
cd spendsplit-web

# 2. Install dependencies
npm install

# 3. Start dev server
npm run dev
```

Your browser opens automatically at **http://localhost:3000**

### Test with Sample CSVs

The `test-csvs/` folder has sample files for every supported bank:

| File | Bank | Format |
|------|------|--------|
| `chase.csv` | Chase | Transaction Date, Post Date, Description, Category, Type, Amount, Memo |
| `amex.csv` | American Express | Date, Description, Card Member, Account #, Amount, ..., Category |
| `citi.csv` | Citi | Status, Date, Description, Debit, Credit |
| `bofa.csv` | Bank of America | Date, Description, Amount, Running Bal. |
| `wellsfargo.csv` | Wells Fargo | No headers — positional columns |
| `capitalone.csv` | Capital One | Transaction Date, Posted Date, Card No., Description, Category, Debit, Credit |
| `discover.csv` | Discover | Trans. Date, Post Date, Description, Amount, Category |

1. Open the app → go to **Import** tab
2. Click **Import CSV from Bank**
3. Select one or more test CSV files
4. The parser auto-detects the bank and imports transactions
5. Go to **Home** to see your dashboard, **Activity** to browse transactions
6. Tap any transaction → **Split** it with friends

You can import multiple banks at once — try importing all 7 test files to see the multi-bank dashboard.

---

## Deploy for Free

### Option A: Vercel (Recommended)

```bash
# 1. Push to GitHub
git init
git add .
git commit -m "SpendSplit"
git remote add origin https://github.com/YOUR_USER/spendsplit.git
git push -u origin main

# 2. Go to vercel.com
#    → "Add New Project"
#    → Import your GitHub repo
#    → Framework: Vite
#    → Click Deploy
#    → Live in ~30 seconds at https://spendsplit-xxx.vercel.app
```

### Option B: Cloudflare Pages

```bash
# 1. Push to GitHub (same as above)

# 2. Go to dash.cloudflare.com
#    → Pages → Create a project
#    → Connect to Git → Select your repo
#    → Build command: npm run build
#    → Output directory: dist
#    → Deploy
```

### Option C: Netlify

```bash
# 1. Push to GitHub

# 2. Go to app.netlify.com
#    → Add new site → Import from Git
#    → Select repo
#    → Build command: npm run build
#    → Publish directory: dist
#    → Deploy
```

### Option D: GitHub Pages

```bash
# Build locally and deploy the dist folder
npm run build

# Push the dist/ folder to a gh-pages branch
# Or use: npx gh-pages -d dist
```

All options give you: free HTTPS, global CDN, custom domain support, zero monthly cost.

---

## Tech Stack

| Layer | Tech | Why |
|-------|------|-----|
| Framework | React 18 | Component model, hooks, fast rendering |
| Build tool | Vite 6 | Instant HMR, fast builds, tiny bundles |
| Storage | IndexedDB | Persistent, 250MB+ capacity, survives browser close |
| Fonts | Outfit + JetBrains Mono | Display + monospace for financial data |
| Styling | CSS-in-JS with variables | No CSS files, themeable, zero dependencies |
| Hosting | Vercel / Cloudflare / Netlify | Free tier, global CDN, auto-deploy from Git |

## Data Storage

All data is stored in your browser's IndexedDB:
- Survives browser close, tab refresh, computer restart
- Each browser/device has its own data (not synced)
- ~500 bytes per transaction
- 10 years of heavy usage ≈ 12 MB (IndexedDB allows 250MB+)
- To clear: Settings → Delete All Data

## Project Structure

```
spendsplit-web/
├── index.html          # Entry point
├── package.json        # Dependencies (just react + vite)
├── vite.config.js      # Dev server config
├── src/
│   ├── main.jsx        # React mount
│   └── App.jsx         # Entire app (single file, ~500 lines)
└── test-csvs/          # Sample bank CSVs for testing
    ├── chase.csv
    ├── amex.csv
    ├── citi.csv
    ├── bofa.csv
    ├── wellsfargo.csv
    ├── capitalone.csv
    └── discover.csv
```
