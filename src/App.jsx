import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { onAuth, loginWithGoogle, logout, fsGetAll, fsPutMany, fsPut, fsDelete, fsClear } from "./firebase.js";

/* ═══════════════════════════════════════════════════════════════
   SPENDSPLIT — Production Web App
   Tech: React 18 + Firebase Auth + Firestore + IndexedDB + CSS-in-JS
   Design: Dark luxury fintech — Outfit + JetBrains Mono
   Hosting: Static deploy to Vercel / Cloudflare Pages (free)
   Storage: Firestore (cloud sync) + IndexedDB (offline fallback)
   ═══════════════════════════════════════════════════════════════ */

// ─── INDEXED DB PERSISTENCE ─────────────────────────────────
const DB_NAME = "spendsplit";
const DB_VERSION = 1;
const STORE = "transactions";

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: "id" });
        store.createIndex("date", "date");
        store.createIndex("bank", "bankName");
        store.createIndex("category", "category");
        store.createIndex("dedup", ["date_str", "amount", "merchant", "bankName"]);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGetAll() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbPutMany(items) {
  const db = await openDB();
  const tx = db.transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  for (const item of items) store.put(item);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbPut(item) {
  const db = await openDB();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).put(item);
  return new Promise((resolve) => { tx.oncomplete = resolve; });
}

async function dbDelete(id) {
  const db = await openDB();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).delete(id);
  return new Promise((resolve) => { tx.oncomplete = resolve; });
}

async function dbClear() {
  const db = await openDB();
  const tx = db.transaction(STORE, "readwrite");
  tx.objectStore(STORE).clear();
  return new Promise((resolve) => { tx.oncomplete = resolve; });
}

// ─── CSV PARSER ENGINE ──────────────────────────────────────
const BANKS = {
  chase: "Chase", amex: "American Express", citi: "Citi",
  bofa: "Bank of America", wells: "Wells Fargo", capone: "Capital One",
  discover: "Discover", bilt: "Bilt", usbank: "US Bank", unknown: "Unknown",
};

function parseCSVLine(line) {
  const fields = []; let cur = ""; let inQ = false;
  for (const ch of line) {
    if (ch === '"') inQ = !inQ;
    else if (ch === ',' && !inQ) { fields.push(cur.trim()); cur = ""; }
    else cur += ch;
  }
  fields.push(cur.trim());
  return fields;
}

function parseDate(s) {
  if (!s) return null;
  const c = s.replace(/["]/g, "").trim();
  const fmts = [
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, // M/D/YYYY
    /^(\d{4})-(\d{2})-(\d{2})$/,       // YYYY-MM-DD
    /^(\d{1,2})-(\d{1,2})-(\d{4})$/,   // M-D-YYYY
    /^(\d{1,2})\/(\d{1,2})\/(\d{2})$/,  // M/D/YY
  ];
  if (fmts[0].test(c)) { const m = c.match(fmts[0]); return new Date(+m[3], +m[1]-1, +m[2]); }
  if (fmts[1].test(c)) { const m = c.match(fmts[1]); return new Date(+m[1], +m[2]-1, +m[3]); }
  if (fmts[2].test(c)) { const m = c.match(fmts[2]); return new Date(+m[3], +m[1]-1, +m[2]); }
  if (fmts[3].test(c)) { const m = c.match(fmts[3]); const y = +m[3]; return new Date(y < 50 ? 2000+y : 1900+y, +m[1]-1, +m[2]); }
  const d = new Date(c); return isNaN(d) ? null : d;
}

function parseAmount(s) {
  if (!s) return null;
  let c = s.replace(/[$",\s]/g, "");
  if (c.startsWith("(") && c.endsWith(")")) c = "-" + c.slice(1, -1);
  const n = parseFloat(c);
  return isNaN(n) ? null : n;
}

function detectBank(lines) {
  for (let i = 0; i < Math.min(lines.length, 5); i++) {
    const f = parseCSVLine(lines[i]).map(x => x.toLowerCase().trim());
    if (f.includes("transaction date") && f.includes("post date") && f.includes("type") && f.includes("amount")) return { idx: i, bank: "chase" };
    if (f.includes("date") && f.includes("description") && f.includes("amount") && (f.includes("card member") || f.includes("account #") || f.includes("appears on your statement as"))) return { idx: i, bank: "amex" };
    if (f.includes("status") && f.includes("date") && f.includes("debit") && f.includes("credit")) return { idx: i, bank: "citi" };
    if (f.includes("transaction date") && f.includes("posted date") && f.includes("card no.") && f.includes("debit")) return { idx: i, bank: "capone" };
    if (f.includes("transaction date") && f.includes("posted date") && f.includes("category") && f.includes("debit") && f.includes("credit") && !f.includes("type")) return { idx: i, bank: "capone" };
    if ((f.includes("trans. date") || f.includes("trans date")) && f.includes("post date") && f.includes("category")) return { idx: i, bank: "discover" };
    if (f.includes("date") && f.includes("description") && f.includes("amount") && (f.includes("running bal.") || f.includes("running balance"))) return { idx: i, bank: "bofa" };
    if (f.includes("posted date") && f.includes("payee") && f.includes("reference number")) return { idx: i, bank: "bofa" };
    if (f.count >= 5 && (f[2] === "*" || f[3] === "*")) return { idx: i, bank: "wells" };
    if (f.includes("date") && f.includes("transaction") && f.includes("name") && f.includes("memo")) return { idx: i, bank: "usbank" };
    if (f.includes("date") && f.includes("description") && f.includes("amount") && f.includes("category") && f.length <= 6 && !f.includes("post date") && !f.includes("card member")) return { idx: i, bank: "bilt" };
  }
  // Wells Fargo no-header detection
  if (lines.length > 0) {
    const f = parseCSVLine(lines[0]);
    if (f.length >= 4 && parseDate(f[0]) && parseAmount(f[1]) !== null) return { idx: -1, bank: "wells" };
  }
  return { idx: 0, bank: "unknown" };
}

function mapCategory(cat, bank) {
  if (!cat) return "other";
  const c = cat.toLowerCase();
  const m = [
    [["food","dining","restaurant","coffee","cafe"],"food"],
    [["groceries","grocery","supermarket","whole foods","trader","aldi","kroger","safeway","costco","walmart"],"groceries"],
    [["gas","fuel","shell","exxon","chevron","bp","sunoco","marathon"],"gas"],
    [["travel","airline","hotel","lodging","airfare","southwest","delta","united","flight"],"travel"],
    [["shopping","merchandise","retail","amazon","target","nordstrom","saks","tj maxx","macy","home depot","best buy","nike"],"shopping"],
    [["entertainment","amusement","movie","theatre","theater","game","streaming"],"entertainment"],
    [["bill","utilities","utility","rent","insurance","phone","internet","telecom","electric","water","verizon","at&t","t-mobile","comcast","spectrum"],"bills"],
    [["health","medical","pharmacy","doctor","dental","cvs","walgreens"],"health"],
    [["transport","auto","parking","uber","lyft","transit","taxi","ride"],"transport"],
    [["subscription","recurring","netflix","spotify","hulu","disney","youtube","apple"],"subscriptions"],
  ];
  for (const [keys, val] of m) { if (keys.some(k => c.includes(k))) return val; }
  return "other";
}

function parseCSV(text, fileName) {
  const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (lines.length < 2) return { bank: "unknown", transactions: [], errors: ["Empty file"] };

  const { idx, bank } = detectBank(lines);
  const headers = idx >= 0 ? parseCSVLine(lines[idx]).map(h => h.toLowerCase().trim()) : [];
  const dataStart = idx >= 0 ? idx + 1 : 0;
  const transactions = []; const errors = [];

  const field = (fields, name) => {
    const i = headers.indexOf(name);
    return i >= 0 && i < fields.length ? fields[i].trim() : null;
  };
  const fieldPartial = (fields, partial) => {
    const i = headers.findIndex(h => h.includes(partial));
    return i >= 0 && i < fields.length ? fields[i].trim() : null;
  };

  for (let li = dataStart; li < lines.length; li++) {
    const f = parseCSVLine(lines[li]);
    try {
      let date, amount, merchant, category, isCredit = false, cardLast4 = null, postDate = null;

      switch (bank) {
        case "chase":
          date = parseDate(field(f, "transaction date"));
          postDate = parseDate(field(f, "post date"));
          merchant = field(f, "description");
          amount = parseAmount(field(f, "amount"));
          category = mapCategory(field(f, "category"), bank);
          if (amount > 0) isCredit = true; // positive = payment
          amount = Math.abs(amount);
          break;
        case "amex":
          date = parseDate(field(f, "date"));
          merchant = field(f, "description");
          amount = parseAmount(field(f, "amount"));
          category = mapCategory(field(f, "category"), bank);
          cardLast4 = (field(f, "account #") || "").slice(-4) || null;
          if (amount < 0) isCredit = true; // negative = credit
          amount = Math.abs(amount);
          break;
        case "citi":
          date = parseDate(field(f, "date"));
          merchant = field(f, "description");
          const citiDebit = parseAmount(field(f, "debit")) || 0;
          const citiCredit = parseAmount(field(f, "credit")) || 0;
          if (citiCredit > 0) { amount = citiCredit; isCredit = true; }
          else { amount = citiDebit; }
          category = mapCategory(merchant, bank);
          break;
        case "bofa":
          date = parseDate(field(f, "date") || field(f, "posted date"));
          merchant = field(f, "description") || field(f, "payee");
          amount = parseAmount(field(f, "amount"));
          category = mapCategory(merchant, bank);
          if (amount > 0) isCredit = true;
          amount = Math.abs(amount);
          break;
        case "wells":
          if (f.length < 4) continue;
          date = parseDate(f[0].replace(/"/g, ""));
          amount = parseAmount(f[1].replace(/"/g, ""));
          merchant = (f[4] || f[3] || "").replace(/"/g, "");
          category = mapCategory(merchant, bank);
          if (amount === null) continue;
          if (amount > 0) isCredit = true;
          amount = Math.abs(amount);
          break;
        case "capone":
          date = parseDate(field(f, "transaction date"));
          postDate = parseDate(field(f, "posted date"));
          merchant = field(f, "description");
          cardLast4 = field(f, "card no.");
          category = mapCategory(field(f, "category"), bank);
          const capDebit = parseAmount(field(f, "debit")) || 0;
          const capCredit = parseAmount(field(f, "credit")) || 0;
          if (capCredit > 0) { amount = capCredit; isCredit = true; }
          else { amount = capDebit; }
          break;
        case "discover":
          date = parseDate(fieldPartial(f, "trans") || field(f, "trans. date") || field(f, "trans date"));
          postDate = parseDate(field(f, "post date"));
          merchant = field(f, "description");
          amount = parseAmount(field(f, "amount"));
          category = mapCategory(field(f, "category"), bank);
          if (amount > 0) isCredit = true; // positive = payment
          amount = Math.abs(amount);
          break;
        case "bilt":
          date = parseDate(field(f, "date"));
          merchant = field(f, "description");
          amount = parseAmount(field(f, "amount"));
          category = mapCategory(field(f, "category"), bank);
          if (amount < 0) isCredit = true;
          amount = Math.abs(amount);
          break;
        case "usbank":
          date = parseDate(field(f, "date"));
          merchant = field(f, "name") || field(f, "transaction");
          amount = parseAmount(field(f, "amount"));
          category = mapCategory(merchant, bank);
          if (amount > 0) isCredit = true;
          amount = Math.abs(amount);
          break;
        default:
          // Generic: look for date/amount/description
          for (let i = 0; i < f.length; i++) {
            if (!date && parseDate(f[i])) date = parseDate(f[i]);
            if (!amount && parseAmount(f[i]) !== null && headers[i]?.includes("amount")) amount = Math.abs(parseAmount(f[i]));
            if (!merchant && (headers[i]?.includes("description") || headers[i]?.includes("name") || headers[i]?.includes("merchant"))) merchant = f[i];
          }
          if (amount) { category = mapCategory(merchant, bank); }
      }

      if (!date || !amount || amount === 0 || !merchant) continue;
      if (isCredit) continue; // skip payments/refunds

      const dateStr = `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
      transactions.push({
        id: crypto.randomUUID(),
        date: date.toISOString(),
        date_str: dateStr,
        month: date.getMonth() + 1,
        year: date.getFullYear(),
        merchant: merchant.replace(/"/g, "").trim(),
        amount,
        category: category || "other",
        bankName: BANKS[bank] || bank,
        cardLast4,
        isSplit: false,
        myShare: amount,
        splitWith: "",
        importedAt: new Date().toISOString(),
      });
    } catch (err) {
      errors.push(`Line ${li + 1}: ${err.message}`);
    }
  }
  return { bank: BANKS[bank], transactions, errors, fileName };
}

// ─── CATEGORIES ─────────────────────────────────────────────
const CATS = [
  { id: "food", label: "Food & Dining", emoji: "🍽️", color: "#E8564A" },
  { id: "groceries", label: "Groceries", emoji: "🛒", color: "#7C5CFC" },
  { id: "gas", label: "Gas & Fuel", emoji: "⛽", color: "#F97316" },
  { id: "transport", label: "Transport", emoji: "🚗", color: "#2DD4BF" },
  { id: "shopping", label: "Shopping", emoji: "🛍️", color: "#A78BFA" },
  { id: "entertainment", label: "Entertainment", emoji: "🎬", color: "#FBBF24" },
  { id: "bills", label: "Bills", emoji: "📄", color: "#3B82F6" },
  { id: "health", label: "Health", emoji: "💊", color: "#10B981" },
  { id: "travel", label: "Travel", emoji: "✈️", color: "#EC4899" },
  { id: "subscriptions", label: "Subscriptions", emoji: "🔄", color: "#06B6D4" },
  { id: "other", label: "Other", emoji: "📦", color: "#6B7280" },
];
const catMap = Object.fromEntries(CATS.map(c => [c.id, c]));
const getCat = id => catMap[id] || catMap.other;

// ─── MONTHS ──────────────────────────────────────────────────
const MO = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

// ─── DONUT CHART ─────────────────────────────────────────────
function Donut({ data, size = 160 }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  if (!total) return null;
  const r = size / 2 - 16, cx = size / 2, cy = size / 2;
  let cum = 0;
  const arcs = data.filter(d => d.value > 0).map(d => {
    const s = (cum / total) * Math.PI * 2 - Math.PI / 2;
    cum += d.value;
    const e = (cum / total) * Math.PI * 2 - Math.PI / 2;
    const lg = e - s > Math.PI ? 1 : 0;
    return { ...d, path: `M${cx} ${cy} L${cx+r*Math.cos(s)} ${cy+r*Math.sin(s)} A${r} ${r} 0 ${lg} 1 ${cx+r*Math.cos(e)} ${cy+r*Math.sin(e)}Z` };
  });
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      {arcs.map((a, i) => <path key={i} d={a.path} fill={a.color} opacity={0.85} />)}
      <circle cx={cx} cy={cy} r={r * 0.55} fill="var(--bg1)" />
      <text x={cx} y={cy - 4} textAnchor="middle" fill="var(--t1)" fontSize={18} fontWeight={700} fontFamily="'JetBrains Mono',monospace">${total.toFixed(0)}</text>
      <text x={cx} y={cy + 14} textAnchor="middle" fill="var(--t3)" fontSize={9} fontFamily="'Outfit',sans-serif">total spent</text>
    </svg>
  );
}

// ─── MAIN APP ────────────────────────────────────────────────
export default function SpendSplit() {
  const [allTxns, setAllTxns] = useState([]);
  const [tab, setTab] = useState("home");
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [year, setYear] = useState(new Date().getFullYear());
  const [loading, setLoading] = useState(true);
  const [importResult, setImportResult] = useState(null);
  const [splitTarget, setSplitTarget] = useState(null);
  const [splitNames, setSplitNames] = useState("");
  const [splitShare, setSplitShare] = useState("");
  const fileRef = useRef(null);
  const [user, setUser] = useState(null);
  const [authLoading, setAuthLoading] = useState(true);

  // Add transaction form
  const [addForm, setAddForm] = useState({ merchant: "", amount: "", category: "food", bank: "Chase", date: new Date().toISOString().split("T")[0] });

  // Listen to auth state
  useEffect(() => {
    return onAuth((u) => { setUser(u); setAuthLoading(false); });
  }, []);

  // Load transactions — Firestore if logged in, IndexedDB if not
  useEffect(() => {
    if (authLoading) return;
    setLoading(true);
    if (user) {
      fsGetAll(user.uid)
        .then(txns => { setAllTxns(txns); setLoading(false); })
        .catch(() => {
          // Fallback to IndexedDB if Firestore fails (offline)
          dbGetAll().then(txns => { setAllTxns(txns); setLoading(false); }).catch(() => setLoading(false));
        });
    } else {
      dbGetAll().then(txns => { setAllTxns(txns); setLoading(false); }).catch(() => setLoading(false));
    }
  }, [user, authLoading]);

  // Sync local IndexedDB data to Firestore on first login
  const syncLocalToCloud = useCallback(async () => {
    if (!user) return;
    const localTxns = await dbGetAll();
    if (localTxns.length > 0) {
      await fsPutMany(user.uid, localTxns);
      // Re-fetch merged data from Firestore
      const merged = await fsGetAll(user.uid);
      setAllTxns(merged);
    }
  }, [user]);

  const handleLogin = useCallback(async () => {
    try {
      await loginWithGoogle();
      // syncLocalToCloud will run via useEffect when user state changes
      setTimeout(() => syncLocalToCloud(), 500);
    } catch (e) { console.error("Login failed:", e); }
  }, [syncLocalToCloud]);

  const handleLogout = useCallback(async () => {
    await logout();
    // Reload from IndexedDB
    const txns = await dbGetAll();
    setAllTxns(txns);
  }, []);

  // Filtered transactions for selected month
  const filtered = useMemo(() =>
    allTxns.filter(t => t.month === month && t.year === year).sort((a, b) => new Date(b.date) - new Date(a.date)),
    [allTxns, month, year]
  );

  const totalSpend = useMemo(() => filtered.reduce((s, t) => s + t.amount, 0), [filtered]);
  const myTotal = useMemo(() => filtered.reduce((s, t) => s + t.myShare, 0), [filtered]);
  const savings = totalSpend - myTotal;

  const catBreakdown = useMemo(() => {
    const map = {};
    filtered.forEach(t => { map[t.category] = (map[t.category] || 0) + t.amount; });
    return Object.entries(map).map(([k, v]) => ({ ...getCat(k), value: v })).sort((a, b) => b.value - a.value);
  }, [filtered]);

  const bankBreakdown = useMemo(() => {
    const map = {};
    filtered.forEach(t => { map[t.bankName] = (map[t.bankName] || 0) + t.amount; });
    return Object.entries(map).sort((a, b) => b[1] - a[1]);
  }, [filtered]);

  const connectedBanks = useMemo(() => {
    const map = {};
    allTxns.forEach(t => {
      if (!map[t.bankName]) map[t.bankName] = { count: 0, cards: new Set() };
      map[t.bankName].count++;
      if (t.cardLast4) map[t.bankName].cards.add(t.cardLast4);
    });
    return Object.entries(map).map(([name, d]) => ({ name, count: d.count, cards: d.cards.size }));
  }, [allTxns]);

  // CSV Import
  const handleImport = useCallback(async (e) => {
    const files = e.target.files;
    if (!files?.length) return;
    let totalImported = 0;
    let lastResult = null;

    for (const file of files) {
      const text = await file.text();
      const result = parseCSV(text, file.name);
      lastResult = result;

      // Deduplicate
      const existing = new Set(allTxns.map(t => `${t.date_str}|${t.amount}|${t.merchant}|${t.bankName}`));
      const newTxns = result.transactions.filter(t => !existing.has(`${t.date_str}|${t.amount}|${t.merchant}|${t.bankName}`));

      if (newTxns.length > 0) {
        await dbPutMany(newTxns);
        if (user) await fsPutMany(user.uid, newTxns);
        totalImported += newTxns.length;
      }
      result.imported = newTxns.length;
      result.skipped = result.transactions.length - newTxns.length;
    }

    const fresh = user ? await fsGetAll(user.uid) : await dbGetAll();
    setAllTxns(fresh);
    setImportResult(lastResult);
    if (fileRef.current) fileRef.current.value = "";
  }, [allTxns, user]);

  // Split
  const saveSplit = useCallback(async () => {
    if (!splitTarget) return;
    const share = parseFloat(splitShare);
    if (isNaN(share) || !splitNames.trim()) return;
    const updated = { ...splitTarget, isSplit: true, myShare: share, splitWith: splitNames.trim() };
    await dbPut(updated);
    if (user) await fsPut(user.uid, updated);
    setAllTxns(prev => prev.map(t => t.id === updated.id ? updated : t));
    setSplitTarget(null); setSplitNames(""); setSplitShare("");
  }, [splitTarget, splitShare, splitNames, user]);

  const removeSplit = useCallback(async (txn) => {
    const updated = { ...txn, isSplit: false, myShare: txn.amount, splitWith: "" };
    await dbPut(updated);
    if (user) await fsPut(user.uid, updated);
    setAllTxns(prev => prev.map(t => t.id === updated.id ? updated : t));
    setSplitTarget(null);
  }, [user]);

  // Add manual
  const addManual = useCallback(async () => {
    const amt = parseFloat(addForm.amount);
    if (!addForm.merchant || isNaN(amt) || amt <= 0) return;
    const d = new Date(addForm.date);
    const txn = {
      id: crypto.randomUUID(), date: d.toISOString(),
      date_str: addForm.date, month: d.getMonth() + 1, year: d.getFullYear(),
      merchant: addForm.merchant, amount: amt, category: addForm.category,
      bankName: addForm.bank, cardLast4: null, isSplit: false, myShare: amt,
      splitWith: "", importedAt: new Date().toISOString(),
    };
    await dbPut(txn);
    if (user) await fsPut(user.uid, txn);
    setAllTxns(prev => [txn, ...prev]);
    setAddForm({ merchant: "", amount: "", category: "food", bank: "Chase", date: new Date().toISOString().split("T")[0] });
  }, [addForm, user]);

  // Delete all
  const clearAll = useCallback(async () => {
    if (!confirm("Delete ALL transactions and splits? This cannot be undone.")) return;
    await dbClear();
    if (user) await fsClear(user.uid);
    setAllTxns([]);
  }, [user]);

  // Styles
  const css = {
    "--bg0": "#050507", "--bg1": "#0c0c10", "--bg2": "#14141a", "--bg3": "#1c1c24",
    "--t1": "#ededf0", "--t2": "#9898a8", "--t3": "#5a5a6e",
    "--acc": "#6d5cff", "--acc2": "#8b7aff", "--accBg": "rgba(109,92,255,0.12)",
    "--green": "#34d399", "--red": "#f87171", "--border": "rgba(255,255,255,0.06)",
    fontFamily: "'Outfit', sans-serif", background: "var(--bg0)", color: "var(--t1)",
    minHeight: "100vh", maxWidth: 480, margin: "0 auto", position: "relative",
    display: "flex", flexDirection: "column",
  };
  const pill = (active) => ({
    background: active ? "var(--acc)" : "var(--bg3)", border: "none", borderRadius: 8,
    padding: "5px 13px", color: active ? "#fff" : "var(--t3)", fontSize: 12,
    fontWeight: 600, cursor: "pointer", flexShrink: 0, fontFamily: "'Outfit',sans-serif",
    transition: "all 0.15s",
  });
  const card = { background: "var(--bg2)", border: "1px solid var(--border)", borderRadius: 16, padding: 16 };
  const input = {
    width: "100%", background: "var(--bg3)", border: "1px solid var(--border)", borderRadius: 12,
    padding: "12px 16px", color: "var(--t1)", fontSize: 14, outline: "none", boxSizing: "border-box",
    fontFamily: "'Outfit',sans-serif",
  };
  const btn = (bg = "var(--acc)") => ({
    width: "100%", padding: 15, borderRadius: 14, border: "none",
    background: bg, color: "#fff", fontSize: 15, fontWeight: 700,
    cursor: "pointer", fontFamily: "'Outfit',sans-serif",
  });

  if (authLoading || loading) return (
    <div style={{ ...css, alignItems: "center", justifyContent: "center" }}>
      <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700;800;900&family=JetBrains+Mono:wght@400;500;600;700&display=swap" rel="stylesheet" />
      <div style={{ fontSize: 40, marginBottom: 16 }}>💳</div>
      <div style={{ fontSize: 18, fontWeight: 700 }}>SpendSplit</div>
      <div style={{ fontSize: 13, color: "var(--t3)", marginTop: 6 }}>Loading...</div>
    </div>
  );

  if (!user) return (
    <div style={{ ...css, alignItems: "center", justifyContent: "center", padding: 32 }}>
      <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700;800;900&family=JetBrains+Mono:wght@400;500;600;700&display=swap" rel="stylesheet" />
      <div style={{ fontSize: 56, marginBottom: 20 }}>💳</div>
      <h1 style={{ fontSize: 28, fontWeight: 800, margin: "0 0 6px", letterSpacing: -0.5 }}>SpendSplit</h1>
      <p style={{ fontSize: 13, color: "var(--t3)", margin: "0 0 32px", textAlign: "center" }}>Track expenses, split bills, sync across devices</p>
      <button onClick={handleLogin} style={{ ...btn(), display: "flex", alignItems: "center", justifyContent: "center", gap: 10, maxWidth: 320 }}>
        <svg width="20" height="20" viewBox="0 0 24 24"><path fill="#fff" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"/><path fill="#fff" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#fff" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#fff" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
        Sign in with Google
      </button>
      <p style={{ fontSize: 11, color: "var(--t3)", marginTop: 20, textAlign: "center", maxWidth: 280 }}>Your data is encrypted and synced securely via Firebase. Only you can access your transactions.</p>
    </div>
  );

  return (
    <div style={css}>
      <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700;800;900&family=JetBrains+Mono:wght@400;500;600;700&display=swap" rel="stylesheet" />

      {/* Content area */}
      <div style={{ flex: 1, overflowY: "auto", paddingBottom: 80 }}>

        {/* ══════ HOME ══════ */}
        {tab === "home" && (
          <div style={{ padding: "20px 20px 0" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div>
                <h1 style={{ fontSize: 24, fontWeight: 800, margin: 0, letterSpacing: -0.5 }}>SpendSplit</h1>
                <p style={{ fontSize: 12, color: "var(--t3)", margin: "2px 0 0" }}>{allTxns.length} transactions • {connectedBanks.length} banks</p>
              </div>
              <div style={{ fontSize: 9, color: user ? "var(--acc)" : "var(--green)", fontFamily: "'JetBrains Mono',monospace", display: "flex", alignItems: "center", gap: 4 }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: user ? "var(--acc)" : "var(--green)", display: "inline-block" }} />
                {user ? "SYNCED" : "ON-DEVICE"}
              </div>
            </div>

            {/* Month selector */}
            <div style={{ display: "flex", gap: 5, margin: "16px 0 14px", overflowX: "auto", scrollbarWidth: "none" }}>
              {MO.map((m, i) => <button key={m} onClick={() => setMonth(i + 1)} style={pill(month === i + 1)}>{m}</button>)}
            </div>

            {/* Summary */}
            <div style={{ ...card, marginBottom: 16, textAlign: "center", padding: "20px 16px" }}>
              <div style={{ fontSize: 9, color: "var(--t3)", fontWeight: 700, letterSpacing: 1.5, fontFamily: "'JetBrains Mono',monospace" }}>TOTAL SPENT</div>
              <div style={{ fontSize: 36, fontWeight: 800, color: "var(--t1)", marginTop: 6, fontFamily: "'JetBrains Mono',monospace" }}>${totalSpend.toFixed(2)}</div>
              <div style={{ fontSize: 11, color: "var(--t3)", marginTop: 4 }}>{filtered.length} transactions in {MO[month - 1]} {year}</div>
              {savings > 0 && (
                <div style={{ display: "inline-block", marginTop: 8, padding: "4px 12px", borderRadius: 8, background: "rgba(52,211,153,0.1)", fontSize: 11, color: "var(--green)", fontWeight: 600 }}>
                  You saved ${savings.toFixed(2)} from splits
                </div>
              )}
            </div>

            {/* Categories */}
            {catBreakdown.length > 0 && (
              <div style={{ ...card, marginBottom: 16 }}>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 14 }}>By Category</div>
                <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
                  <Donut data={catBreakdown} />
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 7 }}>
                    {catBreakdown.slice(0, 6).map(c => (
                      <div key={c.id} style={{ display: "flex", alignItems: "center", gap: 7 }}>
                        <div style={{ width: 7, height: 7, borderRadius: "50%", background: c.color, flexShrink: 0 }} />
                        <span style={{ fontSize: 11, color: "var(--t2)", flex: 1 }}>{c.label}</span>
                        <span style={{ fontSize: 11, fontWeight: 700, fontFamily: "'JetBrains Mono',monospace" }}>${c.value.toFixed(0)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Bank breakdown */}
            {bankBreakdown.length > 0 && (
              <div style={{ ...card, marginBottom: 16 }}>
                <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>By Bank</div>
                {bankBreakdown.map(([name, amt]) => (
                  <div key={name} style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                    <span style={{ fontSize: 11, color: "var(--acc)" }}>◆</span>
                    <span style={{ fontSize: 12, color: "var(--t2)", flex: 1 }}>{name}</span>
                    <span style={{ fontSize: 12, fontWeight: 700, fontFamily: "'JetBrains Mono',monospace" }}>${amt.toFixed(0)}</span>
                  </div>
                ))}
              </div>
            )}

            {/* Recent */}
            <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10 }}>Recent</div>
            {filtered.length === 0 && (
              <div style={{ textAlign: "center", padding: 30, color: "var(--t3)" }}>
                <div style={{ fontSize: 32, marginBottom: 8 }}>📭</div>
                <div style={{ fontSize: 13 }}>No transactions for {MO[month - 1]}</div>
                <div style={{ fontSize: 11, marginTop: 4 }}>Import a CSV from the Import tab</div>
              </div>
            )}
            {filtered.slice(0, 8).map(txn => <TxnRow key={txn.id} txn={txn} onSplit={() => { setSplitTarget(txn); setSplitNames(txn.splitWith || ""); setSplitShare(txn.isSplit ? String(txn.myShare) : ""); }} />)}
          </div>
        )}

        {/* ══════ ACTIVITY ══════ */}
        {tab === "activity" && (
          <div style={{ padding: "20px 20px 0" }}>
            <h2 style={{ fontSize: 22, fontWeight: 800, margin: "0 0 4px" }}>Activity</h2>
            <p style={{ fontSize: 12, color: "var(--t3)", margin: "0 0 12px" }}>{filtered.length} transactions • Tap to split</p>
            <div style={{ display: "flex", gap: 5, marginBottom: 14, overflowX: "auto", scrollbarWidth: "none" }}>
              {MO.map((m, i) => <button key={m} onClick={() => setMonth(i + 1)} style={pill(month === i + 1)}>{m}</button>)}
            </div>
            {filtered.map(txn => (
              <div key={txn.id} onClick={() => { setSplitTarget(txn); setSplitNames(txn.splitWith || ""); setSplitShare(txn.isSplit ? String(txn.myShare) : ""); }}
                style={{ ...card, marginBottom: 8, cursor: "pointer", transition: "background 0.15s" }}
                onMouseEnter={e => e.currentTarget.style.background = "var(--bg3)"}
                onMouseLeave={e => e.currentTarget.style.background = "var(--bg2)"}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <div style={{ width: 38, height: 38, borderRadius: 10, background: `${getCat(txn.category).color}18`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 17 }}>{getCat(txn.category).emoji}</div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{txn.merchant}</div>
                    <div style={{ fontSize: 10, color: "var(--t3)", marginTop: 1 }}>{txn.bankName}{txn.cardLast4 ? ` •${txn.cardLast4}` : ""} • {new Date(txn.date).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <div style={{ fontSize: 14, fontWeight: 700, color: txn.isSplit ? "var(--acc)" : "var(--t1)", fontFamily: "'JetBrains Mono',monospace" }}>${txn.myShare.toFixed(2)}</div>
                    {txn.isSplit && <div style={{ fontSize: 10, color: "var(--t3)" }}>of ${txn.amount.toFixed(2)}</div>}
                  </div>
                </div>
                {txn.isSplit && (
                  <div style={{ marginTop: 8, padding: "6px 10px", borderRadius: 8, background: "var(--accBg)", fontSize: 10, color: "var(--acc)" }}>
                    Split with {txn.splitWith}
                  </div>
                )}
              </div>
            ))}
            {filtered.length === 0 && <div style={{ textAlign: "center", padding: 40, color: "var(--t3)" }}><div style={{ fontSize: 28, marginBottom: 8 }}>📭</div>No transactions for {MO[month - 1]}</div>}
          </div>
        )}

        {/* ══════ IMPORT ══════ */}
        {tab === "import" && (
          <div style={{ padding: "20px 20px 0" }}>
            <h2 style={{ fontSize: 22, fontWeight: 800, margin: "0 0 16px" }}>Import</h2>

            <input ref={fileRef} type="file" accept=".csv,.txt" multiple onChange={handleImport} style={{ display: "none" }} />
            <button onClick={() => fileRef.current?.click()} style={{ ...card, width: "100%", cursor: "pointer", textAlign: "center", padding: "28px 16px", border: "2px dashed rgba(109,92,255,0.3)", background: "var(--accBg)" }}>
              <div style={{ fontSize: 32, marginBottom: 8 }}>📥</div>
              <div style={{ fontSize: 15, fontWeight: 700 }}>Import CSV from Bank</div>
              <div style={{ fontSize: 11, color: "var(--t3)", marginTop: 4 }}>Chase • Amex • Citi • BofA • Wells Fargo • Capital One • Discover • Bilt • US Bank</div>
            </button>

            {importResult && (
              <div style={{ ...card, marginTop: 12 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                  <span style={{ color: importResult.errors.length === 0 ? "var(--green)" : "#fbbf24" }}>{importResult.errors.length === 0 ? "✓" : "⚠"}</span>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>{importResult.fileName}</span>
                </div>
                <div style={{ fontSize: 12, color: "var(--t2)" }}>Bank: {importResult.bank}</div>
                <div style={{ fontSize: 12, color: "var(--green)" }}>{importResult.imported ?? importResult.transactions.length} imported{importResult.skipped ? `, ${importResult.skipped} duplicates skipped` : ""}</div>
                {importResult.errors.length > 0 && <div style={{ fontSize: 11, color: "#fbbf24", marginTop: 4 }}>{importResult.errors.length} rows skipped</div>}
              </div>
            )}

            {connectedBanks.length > 0 && (
              <div style={{ marginTop: 16 }}>
                <div style={{ fontSize: 10, color: "var(--t3)", fontWeight: 700, letterSpacing: 1, fontFamily: "'JetBrains Mono',monospace", marginBottom: 10 }}>IMPORTED BANKS</div>
                {connectedBanks.map(b => (
                  <div key={b.name} style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
                    <div style={{ width: 34, height: 34, borderRadius: 9, background: "var(--accBg)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 14, color: "var(--acc)" }}>◆</div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{b.name}</div>
                      <div style={{ fontSize: 10, color: "var(--t3)" }}>{b.count} transactions</div>
                    </div>
                    <div style={{ fontSize: 10, color: "var(--green)", fontWeight: 600 }}>Imported</div>
                  </div>
                ))}
              </div>
            )}

            {/* Add manual */}
            <div style={{ marginTop: 20 }}>
              <div style={{ fontSize: 10, color: "var(--t3)", fontWeight: 700, letterSpacing: 1, fontFamily: "'JetBrains Mono',monospace", marginBottom: 10 }}>ADD MANUALLY</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <input placeholder="Merchant name" value={addForm.merchant} onChange={e => setAddForm(p => ({ ...p, merchant: e.target.value }))} style={input} />
                <div style={{ display: "flex", gap: 8 }}>
                  <input placeholder="Amount" type="number" value={addForm.amount} onChange={e => setAddForm(p => ({ ...p, amount: e.target.value }))} style={{ ...input, flex: 1 }} />
                  <input type="date" value={addForm.date} onChange={e => setAddForm(p => ({ ...p, date: e.target.value }))} style={{ ...input, flex: 1 }} />
                </div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {CATS.map(c => (
                    <button key={c.id} onClick={() => setAddForm(p => ({ ...p, category: c.id }))} style={{
                      background: addForm.category === c.id ? `${c.color}30` : "var(--bg3)",
                      border: "1px solid", borderColor: addForm.category === c.id ? c.color : "var(--border)",
                      borderRadius: 7, padding: "4px 8px", fontSize: 10, cursor: "pointer",
                      color: addForm.category === c.id ? c.color : "var(--t3)", fontWeight: 600,
                      fontFamily: "'Outfit',sans-serif",
                    }}>{c.emoji} {c.label}</button>
                  ))}
                </div>
                <select value={addForm.bank} onChange={e => setAddForm(p => ({ ...p, bank: e.target.value }))} style={{ ...input, appearance: "none" }}>
                  {Object.values(BANKS).filter(b => b !== "Unknown").map(b => <option key={b} value={b}>{b}</option>)}
                </select>
                <button onClick={addManual} style={btn()}>Add Transaction</button>
              </div>
            </div>

            {/* How-to */}
            <div style={{ ...card, marginTop: 16 }}>
              <div style={{ fontSize: 10, color: "var(--t3)", fontWeight: 700, letterSpacing: 1, fontFamily: "'JetBrains Mono',monospace", marginBottom: 10 }}>HOW TO GET CSVs</div>
              {[
                ["Chase", "Account Activity → ↓ icon → CSV"],
                ["Amex", "Statements & Activity → Download → CSV"],
                ["Citi", "View Transactions → ↓ icon → CSV"],
                ["BofA", "Activity → Download Transactions"],
                ["Wells Fargo", "Account Summary → Download"],
                ["Capital One", "Download Transactions → CSV"],
                ["Discover", "Activity → Export → CSV"],
              ].map(([b, s]) => (
                <div key={b} style={{ display: "flex", gap: 8, marginBottom: 5, alignItems: "baseline" }}>
                  <span style={{ fontSize: 11, fontWeight: 700, color: "var(--acc)", minWidth: 55 }}>{b}</span>
                  <span style={{ fontSize: 11, color: "var(--t3)" }}>{s}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ══════ SETTINGS ══════ */}
        {tab === "settings" && (
          <div style={{ padding: "20px 20px 0" }}>
            <h2 style={{ fontSize: 22, fontWeight: 800, margin: "0 0 16px" }}>Settings</h2>

            {/* Account card */}
            <div style={{ ...card, marginBottom: 12 }}>
              <div style={{ fontSize: 10, color: "var(--t3)", fontWeight: 700, letterSpacing: 1, fontFamily: "'JetBrains Mono',monospace", marginBottom: 10 }}>ACCOUNT</div>
              {user ? (
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                    <img src={user.photoURL} alt="" style={{ width: 36, height: 36, borderRadius: "50%" }} referrerPolicy="no-referrer" />
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>{user.displayName}</div>
                      <div style={{ fontSize: 11, color: "var(--t3)" }}>{user.email}</div>
                    </div>
                  </div>
                  <div style={{ padding: "6px 10px", borderRadius: 8, background: "rgba(109,92,255,0.1)", fontSize: 11, color: "var(--acc)", fontWeight: 600, marginBottom: 10 }}>
                    Cloud sync active — data saved across all devices
                  </div>
                  <button onClick={handleLogout} style={{ ...btn("var(--bg3)"), color: "var(--t2)", fontSize: 13, padding: 12 }}>Sign Out</button>
                </div>
              ) : (
                <div>
                  <div style={{ fontSize: 12, color: "var(--t2)", marginBottom: 10 }}>Sign in to sync your data across all your devices</div>
                  <button onClick={handleLogin} style={{ ...btn(), display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                    <svg width="18" height="18" viewBox="0 0 24 24"><path fill="#fff" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"/><path fill="#fff" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#fff" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/><path fill="#fff" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>
                    Sign in with Google
                  </button>
                </div>
              )}
            </div>

            <div style={{ ...card, marginBottom: 12 }}>
              <div style={{ fontSize: 10, color: "var(--t3)", fontWeight: 700, letterSpacing: 1, fontFamily: "'JetBrains Mono',monospace", marginBottom: 10 }}>STORAGE</div>
              {[
                ["Transactions", String(allTxns.length)],
                ["Banks", String(connectedBanks.length)],
                ["Storage", user ? "Firestore (cloud)" : "IndexedDB (on-device)"],
                ["Encryption", user ? "Google Cloud" : "Browser-managed"],
                ["Server", user ? "Firebase — synced" : "None — 100% local"],
              ].map(([k, v]) => (
                <div key={k} style={{ display: "flex", justifyContent: "space-between", padding: "7px 0", borderBottom: "1px solid var(--border)" }}>
                  <span style={{ fontSize: 13 }}>{k}</span>
                  <span style={{ fontSize: 12, color: v.includes("None") || v.includes("local") || v.includes("on-device") || v.includes("synced") || v.includes("cloud") ? "var(--green)" : "var(--t2)", fontFamily: "'JetBrains Mono',monospace" }}>{v}</span>
                </div>
              ))}
            </div>

            <div style={{ ...card, marginBottom: 12 }}>
              <div style={{ fontSize: 10, color: "var(--t3)", fontWeight: 700, letterSpacing: 1, fontFamily: "'JetBrains Mono',monospace", marginBottom: 10 }}>SUPPORTED BANKS</div>
              {Object.values(BANKS).filter(b => b !== "Unknown").map(b => (
                <div key={b} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0" }}>
                  <span style={{ fontSize: 13 }}>{b}</span>
                  <span style={{ fontSize: 11, color: "var(--green)" }}>✓ CSV</span>
                </div>
              ))}
            </div>

            <div style={{ ...card, marginBottom: 12 }}>
              <div style={{ fontSize: 10, color: "var(--t3)", fontWeight: 700, letterSpacing: 1, fontFamily: "'JetBrains Mono',monospace", marginBottom: 10 }}>TECH STACK</div>
              {[
                ["Framework", "React 18"],
                ["Storage", "IndexedDB"],
                ["Hosting", "Vercel / Cloudflare Pages"],
                ["Cost", "$0 forever"],
              ].map(([k, v]) => (
                <div key={k} style={{ display: "flex", justifyContent: "space-between", padding: "6px 0" }}>
                  <span style={{ fontSize: 13, color: "var(--t2)" }}>{k}</span>
                  <span style={{ fontSize: 12, fontFamily: "'JetBrains Mono',monospace" }}>{v}</span>
                </div>
              ))}
            </div>

            <button onClick={clearAll} style={{ ...btn("var(--red)"), marginTop: 4 }}>Delete All Data</button>
          </div>
        )}
      </div>

      {/* ══════ SPLIT MODAL ══════ */}
      {splitTarget && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", backdropFilter: "blur(8px)", display: "flex", alignItems: "flex-end", justifyContent: "center", zIndex: 100 }} onClick={() => setSplitTarget(null)}>
          <div onClick={e => e.stopPropagation()} style={{ width: "100%", maxWidth: 480, background: "var(--bg1)", borderRadius: "24px 24px 0 0", padding: 24 }}>
            <div style={{ width: 36, height: 4, borderRadius: 2, background: "var(--border)", margin: "0 auto 20px" }} />
            <div style={{ textAlign: "center", marginBottom: 20 }}>
              <div style={{ fontSize: 16, fontWeight: 700 }}>{splitTarget.merchant}</div>
              <div style={{ fontSize: 28, fontWeight: 800, fontFamily: "'JetBrains Mono',monospace", marginTop: 4 }}>${splitTarget.amount.toFixed(2)}</div>
              <div style={{ fontSize: 11, color: "var(--t3)", marginTop: 2 }}>{new Date(splitTarget.date).toLocaleDateString()} • {splitTarget.bankName}</div>
            </div>
            <div style={{ fontSize: 10, color: "var(--t3)", fontWeight: 700, letterSpacing: 1, marginBottom: 6, fontFamily: "'JetBrains Mono',monospace" }}>SPLIT WITH</div>
            <input placeholder="Names, comma separated" value={splitNames} onChange={e => setSplitNames(e.target.value)} style={{ ...input, marginBottom: 10 }} />
            <div style={{ fontSize: 10, color: "var(--t3)", fontWeight: 700, letterSpacing: 1, marginBottom: 6, fontFamily: "'JetBrains Mono',monospace" }}>YOUR SHARE ($)</div>
            <input placeholder="0.00" type="number" value={splitShare} onChange={e => setSplitShare(e.target.value)} style={{ ...input, marginBottom: 10 }} />
            {splitShare && parseFloat(splitShare) > 0 && parseFloat(splitShare) < splitTarget.amount && (
              <div style={{ padding: "8px 12px", borderRadius: 10, background: "rgba(52,211,153,0.1)", marginBottom: 10, fontSize: 12, color: "var(--green)", fontWeight: 600 }}>
                Saving ${(splitTarget.amount - parseFloat(splitShare)).toFixed(2)}
              </div>
            )}
            <div style={{ display: "flex", gap: 6, marginBottom: 12 }}>
              {[2, 3, 4].map(d => (
                <button key={d} onClick={() => setSplitShare(String((splitTarget.amount / d).toFixed(2)))} style={{
                  flex: 1, padding: "10px", borderRadius: 10, border: "none",
                  background: "var(--accBg)", color: "var(--acc)", fontSize: 14,
                  fontWeight: 700, cursor: "pointer", fontFamily: "'JetBrains Mono',monospace",
                }}>÷{d}</button>
              ))}
            </div>
            <button onClick={saveSplit} style={{ ...btn(), marginBottom: 8 }}>Save Split</button>
            {splitTarget.isSplit && (
              <button onClick={() => removeSplit(splitTarget)} style={{ ...btn("transparent"), border: "1px solid rgba(248,113,113,0.3)", color: "var(--red)" }}>Remove Split</button>
            )}
          </div>
        </div>
      )}

      {/* ══════ TAB BAR ══════ */}
      <div style={{
        position: "fixed", bottom: 0, left: "50%", transform: "translateX(-50%)",
        width: "100%", maxWidth: 480, background: "rgba(5,5,7,0.9)", backdropFilter: "blur(20px)",
        borderTop: "1px solid var(--border)", display: "flex", justifyContent: "space-around",
        padding: "10px 0 env(safe-area-inset-bottom, 24px)", zIndex: 50,
      }}>
        {[
          { id: "home", icon: "⌂", label: "Home" },
          { id: "activity", icon: "☰", label: "Activity" },
          { id: "import", icon: "↓", label: "Import" },
          { id: "settings", icon: "⚙", label: "Settings" },
        ].map(t => (
          <button key={t.id} onClick={() => setTab(t.id)} style={{
            background: "none", border: "none", cursor: "pointer", display: "flex",
            flexDirection: "column", alignItems: "center", gap: 2,
            color: tab === t.id ? "var(--acc)" : "var(--t3)", fontFamily: "'Outfit',sans-serif",
          }}>
            <span style={{ fontSize: t.id === "import" ? 20 : 17, lineHeight: 1 }}>{t.icon}</span>
            <span style={{ fontSize: 9, fontWeight: 600 }}>{t.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── TRANSACTION ROW COMPONENT ───────────────────────────────
function TxnRow({ txn, onSplit }) {
  const cat = getCat(txn.category);
  return (
    <div onClick={onSplit} style={{
      display: "flex", alignItems: "center", gap: 10, padding: "10px 0",
      borderBottom: "1px solid var(--border)", cursor: "pointer",
    }}>
      <div style={{ width: 36, height: 36, borderRadius: 10, background: `${cat.color}18`, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>{cat.emoji}</div>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{txn.merchant}</div>
        <div style={{ fontSize: 10, color: "var(--t3)", marginTop: 1 }}>
          {txn.bankName}{txn.cardLast4 ? ` •${txn.cardLast4}` : ""}{txn.isSplit ? " • Split" : ""}
        </div>
      </div>
      <div style={{ textAlign: "right" }}>
        {txn.isSplit && <div style={{ fontSize: 10, color: "var(--t3)", textDecoration: "line-through", fontFamily: "'JetBrains Mono',monospace" }}>${txn.amount.toFixed(2)}</div>}
        <div style={{ fontSize: 13, fontWeight: 700, color: txn.isSplit ? "var(--acc)" : "var(--t1)", fontFamily: "'JetBrains Mono',monospace" }}>${txn.myShare.toFixed(2)}</div>
      </div>
    </div>
  );
}
