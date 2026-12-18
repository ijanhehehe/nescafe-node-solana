const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const DB_FILE = path.join(__dirname, "..", "data", "db.json");
const STATIC = path.join(__dirname, "..", "static");
const MEMO = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const sol = require("./solana");
const RPC = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const solPer100 = () => { const v = Number(process.env.SOL_PER_100_POINTS || 0.01); return Number.isFinite(v) && v > 0 ? v : 0.01; };
const minClaimPts = () => { const v = Number(process.env.MIN_CLAIM_POINTS || 10); return Number.isInteger(v) && v > 0 ? v : 10; };
const ptsToLamports = (pts) => Math.floor((pts / 100) * solPer100() * 1e9);
const now = () => new Date().toISOString();
const uid = () => crypto.randomUUID();
class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
const bad = (m, s = 400) => { throw new HttpError(s, m); };

// ---------- penyimpanan: satu file JSON (tanpa database) ----------
const hashPw = (pw, salt = crypto.randomBytes(16).toString("hex")) => salt + ":" + crypto.scryptSync(pw, salt, 32).toString("hex");
const cekPw = (pw, h) => { const [s] = h.split(":"); return crypto.timingSafeEqual(Buffer.from(hashPw(pw, s)), Buffer.from(h)); };
function seed() {
  const kb = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "pengetahuan.json"), "utf8"));
  const d = { secret: crypto.randomBytes(32).toString("hex"), users: [], tx: [], rewards: [], promos: [], purchases: [], redemptions: [], nonces: [], knowledge: kb, chats: [], audit: [] };
  d.users.push({ id: uid(), name: "Admin (demo)", email: "admin@nescafe.id", pw: hashPw(process.env.ADMIN_PASSWORD || "admin123"), role: "admin", wallet: null, wallet_verified: false, created_at: now() });
  d.users.push({ id: uid(), name: "Pelanggan Demo", email: "pelanggan@nescafe.id", pw: hashPw("demo123"), role: "pelanggan", wallet: null, wallet_verified: false, created_at: now() });
  [["NESCAFÉ Classic 50g", "Kopi instan klasik (data dummy)", 50, 20], ["NESCAFÉ Gold 50g", "Kopi premium (data dummy)", 120, 10],
   ["Tumbler NESCAFÉ", "Merchandise (data dummy)", 200, 5], ["Voucher Belanja Rp25.000", "Voucher (data dummy)", 150, 15]]
    .forEach(([name, description, points_required, stock]) => d.rewards.push({ id: uid(), name, description, points_required, stock, is_active: true }));
  d.promos.push({ id: uid(), title: "Promo Demo", description: "Contoh promosi (data dummy untuk demonstrasi)", is_active: true });
  return d;
}
let db;
function load() { fs.mkdirSync(path.dirname(DB_FILE), { recursive: true }); db = fs.existsSync(DB_FILE) ? JSON.parse(fs.readFileSync(DB_FILE, "utf8")) : seed(); save(); }
function save() { fs.writeFileSync(DB_FILE + ".tmp", JSON.stringify(db, null, 1)); fs.renameSync(DB_FILE + ".tmp", DB_FILE); }
const log = (actor, action, detail) => db.audit.push({ id: uid(), actor, action, detail, at: now() });

// ---------- token ----------
const b64u = (b) => Buffer.from(b).toString("base64url");
const sign = (p) => { const body = b64u(JSON.stringify({ ...p, exp: Date.now() + 7 * 864e5 })); return body + "." + crypto.createHmac("sha256", db.secret).update(body).digest("base64url"); };
function verifyToken(t) {
  const [body, sig] = String(t || "").split(".");
  if (!body || !sig || crypto.createHmac("sha256", db.secret).update(body).digest("base64url") !== sig) return null;
  const p = JSON.parse(Buffer.from(body, "base64url").toString()); return p.exp > Date.now() ? p : null;
}

// ---------- poin ----------
const balance = (id) => db.tx.filter((t) => t.user_id === id).reduce((s, t) => s + t.points, 0);
function addTx(user_id, points, type, description) {
  const t = { id: uid(), ref: "NR-" + crypto.randomBytes(4).toString("hex").toUpperCase(), user_id, points, type, description, signature: null, chain_status: "simulasi", created_at: now() };
  db.tx.push(t); return t;
}
const pub = (u) => ({ id: u.id, name: u.name, email: u.email, role: u.role, wallet: u.wallet, wallet_verified: u.wallet_verified });

// ---------- wallet: base58 + verifikasi Ed25519 (crypto bawaan Node) ----------
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58dec(s) { let n = 0n; for (const c of s) { const i = B58.indexOf(c); if (i < 0) bad("Alamat wallet tidak valid"); n = n * 58n + BigInt(i); }
  let h = n.toString(16); if (h.length % 2) h = "0" + h; const lead = s.match(/^1*/)[0].length; return Buffer.concat([Buffer.alloc(lead), Buffer.from(h === "00" ? "" : h, "hex")]); }
function verifyEd25519(addr, msg, sigB64) {
  const pk = b58dec(addr); if (pk.length !== 32) bad("Alamat wallet tidak valid");
  const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), pk]), format: "der", type: "spki" });
  return crypto.verify(null, Buffer.from(msg), key, Buffer.from(sigB64, "base64"));
}
async function fetchChainTx(signature) {
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(8000),
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransaction", params: [signature, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }] }) });
      const res = (await r.json()).result;
      if (res) { const m = res.transaction.message, payer = (m.accountKeys || []).find((k) => k && k.signer);
        const ix = (m.instructions || []).find((x) => x.program === "spl-memo" || x.programId === MEMO);
        return { ok: (res.meta || {}).err == null, payer: payer && payer.pubkey, memo: ix && typeof ix.parsed === "string" ? ix.parsed : null }; }
    } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}

// ---------- RAG sederhana (kata kunci) + Groq ----------
const STOP = new Set("yang dan dari ini itu apa apakah bagaimana gimana dengan untuk atau tidak kalau ada adalah saya aku bisa cara nescafe".split(" "));
const kata = (t) => String(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter((k) => k.length >= 3 && !STOP.has(k));
const cocok = (a, b) => a === b || (b.length >= 4 && a.startsWith(b)) || (a.length >= 4 && b.startsWith(a));
function cari(q, maks = 3) {
  const ks = [...new Set(kata(q))];
  return db.knowledge.filter((d) => d.is_active).map((d) => { const w = new Set(kata([d.title, d.category, d.content].join(" ")));
    return { d, skor: ks.filter((k) => [...w].some((x) => cocok(k, x))).length }; })
    .filter((x) => x.skor > 0).sort((a, b) => b.skor - a.skor).slice(0, maks).map((x) => x.d);
}
async function tanyaGroq(q, docs) {
  const key = process.env.GROQ_API_KEY; if (!key) bad("AI Groq belum dikonfigurasi. Isi GROQ_API_KEY di file .env lalu jalankan ulang server.", 503);
  const sys = "Kamu NESCAFÉ AI Assistant. Jawab HANYA berdasarkan catatan di bawah, dalam bahasa Indonesia yang ramah dan singkat, tanpa markdown. Sebut judul catatan yang dipakai. Jangan mengarang harga, promosi, aturan poin, atau info produk. Jangan mengaku bisa mengubah poin atau menyetujui penukaran. Jangan pernah meminta password, seed phrase, atau private key.";
  const ctx = docs.map((d) => `[${d.title}] ${d.content}`).join("\n\n");
  let r;
  try { r = await fetch("https://api.groq.com/openai/v1/chat/completions", { method: "POST", signal: AbortSignal.timeout(30000),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
    body: JSON.stringify({ model: process.env.GROQ_MODEL || "openai/gpt-oss-20b", max_tokens: 700, temperature: 0.2,
      messages: [{ role: "system", content: sys }, { role: "user", content: `CATATAN:\n${ctx}\n\nPERTANYAAN: ${q}` }] }) }); }
  catch { bad("Groq tidak dapat dihubungi. Periksa koneksi internet.", 502); }
  if (!r.ok) { console.error("[Groq]", r.status, (await r.text()).slice(0, 300)); bad(r.status === 401 ? "GROQ_API_KEY tidak valid." : "Groq error (" + r.status + "). Cek terminal.", 502); }
  return ((await r.json()).choices?.[0]?.message?.content || "").trim() || bad("Groq tidak mengembalikan jawaban.", 502);
}
const hits = new Map();

// ---------- rute ----------
const routes = [];
const R = (method, p, role, fn) => routes.push({ method, re: new RegExp("^" + p.replace(/:(\w+)/g, "(?<$1>[^/]+)") + "$"), role, fn });
const num = (v, min = 1) => { const n = Number(v); if (!Number.isInteger(n) || n < min) bad("Angka tidak valid"); return n; };
const str = (v, max = 200) => { const s = String(v ?? "").trim(); if (!s || s.length > max) bad("Isian wajib diisi (maks " + max + " karakter)"); return s; };

R("POST", "/api/register", null, ({ body }) => {
  const email = str(body.email).toLowerCase(), pw = str(body.password, 100);
  if (!/^\S+@\S+\.\S+$/.test(email)) bad("Email tidak valid"); if (pw.length < 6) bad("Password minimal 6 karakter");
  if (db.users.some((u) => u.email === email)) bad("Email sudah terdaftar", 409);
  const u = { id: uid(), name: str(body.name, 80), email, pw: hashPw(pw), role: "pelanggan", wallet: null, wallet_verified: false, created_at: now() };
  db.users.push(u); save(); return { token: sign({ id: u.id }), user: pub(u) };
});
R("POST", "/api/login", null, ({ body }) => {
  const u = db.users.find((x) => x.email === String(body.email || "").toLowerCase());
  if (!u || !cekPw(String(body.password || ""), u.pw)) bad("Email atau password salah", 401);
  if (u.role === "admin") { log(u.id, "login_admin"); save(); } return { token: sign({ id: u.id }), user: pub(u) };
});
R("GET", "/api/me", "user", ({ user }) => ({ user: pub(user), balance: balance(user.id),
  transactions: db.tx.filter((t) => t.user_id === user.id).sort((a, b) => b.created_at.localeCompare(a.created_at)),
  redemptions: db.redemptions.filter((r) => r.user_id === user.id).sort((a, b) => b.created_at.localeCompare(a.created_at)) }));
R("GET", "/api/info", null, () => {
  let tr = null; try { tr = sol.loadTreasury(); } catch {}
  return { rewards: db.rewards.filter((r) => r.is_active), promos: db.promos.filter((p) => p.is_active), ai: !!process.env.GROQ_API_KEY,
    solana: { configured: !!tr, treasury_wallet: tr ? tr.pubBase58 : null, sol_per_100_points: solPer100(), min_claim_points: minClaimPts(), rpc: RPC } };
});
R("GET", "/api/verify/:ref", null, ({ params }) => { // publik: cek bukti transaksi poin
  const t = db.tx.find((x) => x.ref === params.ref.toUpperCase()); if (!t) bad("Kode transaksi tidak ditemukan", 404);
  return { ref: t.ref, jenis: t.type, poin: t.points, tanggal: t.created_at, signature: t.signature, chain_status: t.chain_status,
    label: t.signature ? "Tercatat di Solana Devnet" : "SIMULASI – BELUM TERCATAT DI BLOCKCHAIN" }; });

R("POST", "/api/wallet/nonce", "user", ({ user, body }) => {
  const wallet = str(body.wallet, 60); b58dec(wallet);
  const nonce = crypto.randomBytes(16).toString("hex");
  db.nonces = db.nonces.filter((n) => Date.parse(n.expires) > Date.now());
  db.nonces.push({ user_id: user.id, wallet, nonce, expires: new Date(Date.now() + 5 * 6e4).toISOString(), used: false }); save();
  return { nonce, message: `NESCAFÉ Rewards (Solana Devnet)\nVerifikasi kepemilikan wallet\nNonce: ${nonce}` };
});
R("POST", "/api/wallet/link", "user", ({ user, body }) => {
  const n = db.nonces.find((x) => x.nonce === body.nonce && x.user_id === user.id && x.wallet === body.wallet && !x.used && Date.parse(x.expires) > Date.now());
  if (!n) bad("Nonce tidak valid atau kedaluwarsa");
  const msg = `NESCAFÉ Rewards (Solana Devnet)\nVerifikasi kepemilikan wallet\nNonce: ${n.nonce}`;
  let ok = false; try { ok = verifyEd25519(body.wallet, msg, body.signature); } catch {}
  if (!ok) bad("Tanda tangan tidak valid (verifikasi gagal)");
  if (db.users.some((u) => u.wallet === body.wallet && u.id !== user.id)) bad("Wallet sudah terhubung ke akun lain", 409);
  n.used = true; user.wallet = body.wallet; user.wallet_verified = true; save(); return { user: pub(user) };
});
R("POST", "/api/wallet/unlink", "user", ({ user }) => { user.wallet = null; user.wallet_verified = false; save(); return { user: pub(user) }; });
R("POST", "/api/chain/confirm", "user", async ({ user, body }) => { // catat bukti poin ke Devnet (ditandatangani pelanggan di Phantom)
  const t = db.tx.find((x) => x.id === body.txId && x.user_id === user.id); if (!t) bad("Transaksi tidak ditemukan", 404);
  if (!user.wallet_verified) bad("Verifikasi wallet dulu");
  const c = await fetchChainTx(str(body.signature, 120)); if (!c) bad("Transaksi belum ditemukan di Devnet, coba lagi sebentar lagi", 422);
  if (!c.ok || c.memo !== "NESCAFE|" + t.ref || c.payer !== user.wallet) bad("Transaksi on-chain tidak cocok (memo/pembayar)", 422);
  t.signature = body.signature; t.chain_status = "berhasil"; log(user.id, "catat_blockchain", t.ref); save(); return { ok: true }; });


R("GET", "/api/solana/info", "user", async ({ user }) => {
  let tr = null; try { tr = sol.loadTreasury(); } catch (e) { return { configured: false, error: e.message, sol_per_100_points: solPer100(), min_claim_points: minClaimPts() }; }
  let treasury_sol = null, user_sol = null;
  if (tr) { try { treasury_sol = (await sol.getSolBalance(RPC, tr.pubBase58)).sol; } catch {} }
  if (user.wallet_verified && user.wallet) { try { user_sol = (await sol.getSolBalance(RPC, user.wallet)).sol; } catch {} }
  return { configured: !!tr, treasury_wallet: tr ? tr.pubBase58 : null, treasury_sol, user_sol,
    sol_per_100_points: solPer100(), min_claim_points: minClaimPts(), rpc: RPC };
});

R("POST", "/api/solana/claim", "user", async ({ user, body }) => {
  if (!user.wallet_verified || !user.wallet) bad("Hubungkan & verifikasi Phantom Wallet dulu di menu Wallet", 400);
  const pts = num(body.points, minClaimPts());
  if (balance(user.id) < pts) bad("Saldo poin tidak cukup", 409);
  let tr = null; try { tr = sol.loadTreasury(); } catch (e) { bad("Konfigurasi treasury Solana error: " + e.message, 500); }
  if (!tr) bad("Treasury Wallet belum dikonfigurasi. Jalankan `node scripts/generate-treasury.js` lalu isi SOLANA_TREASURY_SECRET_B58 di .env", 503);
  const lamports = ptsToLamports(pts);
  if (lamports < 1) bad("Nilai SOL terlalu kecil");
  const solAmt = lamports / 1e9;
  const tx = addTx(user.id, -pts, "keluar", `Tukar ${pts} poin -> ${solAmt} SOL Devnet`);
  tx.chain_status = "mengirim";
  save();
  try {
    const res = await sol.sendSolTransfer({
      rpcUrl: RPC,
      treasury: tr,
      toAddress: user.wallet,
      lamports,
      memoText: `NESCAFE|CLAIM|${tx.ref}|${pts}pts`,
    });
    tx.signature = res.signature;
    tx.chain_status = "berhasil";
    log(user.id, "klaim_sol", `${tx.ref} ${pts}pts -> ${solAmt} SOL`);
    save();
    return { ok: true, ref: tx.ref, points_used: pts, sol_sent: solAmt, signature: res.signature,
      explorer: `https://explorer.solana.com/tx/${res.signature}?cluster=devnet` };
  } catch (e) {
    // Rollback transaksi jika pengiriman ke Devnet gagal
    db.tx = db.tx.filter((x) => x.id !== tx.id);
    log(user.id, "klaim_sol_gagal", `${tx.ref}: ${e.message}`);
    save();
    bad("Gagal kirim SOL di Devnet: " + e.message, 502);
  }
});

R("POST", "/api/redeem", "user", ({ user, body }) => { // sinkron di satu proses Node = atomik
  const rw = db.rewards.find((r) => r.id === body.rewardId && r.is_active); if (!rw) bad("Hadiah tidak ditemukan", 404);
  if (rw.stock < 1) bad("Stok habis", 409); if (balance(user.id) < rw.points_required) bad("Poin tidak cukup", 409);
  rw.stock--; const tx = addTx(user.id, -rw.points_required, "keluar", "Tukar " + rw.name);
  const r = { id: uid(), user_id: user.id, reward_id: rw.id, reward_name: rw.name, points_used: rw.points_required, status: "menunggu", tx_ref: tx.ref, created_at: now() };
  db.redemptions.push(r); log(user.id, "penukaran", r.id); save(); return r; });

R("POST", "/api/ai/tanya", "user", async ({ user, body }) => {
  const q = str(body.question, 500), a = (hits.get(user.id) || []).filter((t) => Date.now() - t < 6e4);
  if (a.length >= 10) bad("Terlalu banyak pertanyaan. Tunggu semenit.", 429); a.push(Date.now()); hits.set(user.id, a);
  const docs = cari(q);
  const answer = docs.length ? await tanyaGroq(q, docs) : "Maaf, informasi tentang itu belum tersedia di knowledge base NESCAFÉ Rewards.";
  db.chats.push({ id: uid(), user_id: user.id, question: q, answer, doc_ids: docs.map((d) => d.id), created_at: now() }); save();
  return { answer, sources: docs.map((d) => d.title) }; });

// admin
R("GET", "/api/admin/data", "admin", () => ({
  stats: { pelanggan: db.users.filter((u) => u.role === "pelanggan").length, total_poin: db.tx.filter((t) => t.points > 0).reduce((s, t) => s + t.points, 0),
    pembelian_terverifikasi: db.purchases.filter((p) => p.status === "terverifikasi").length, penukaran: db.redemptions.length,
    transaksi_blockchain: db.tx.filter((t) => t.signature).length, percakapan_ai: db.chats.length },
  users: db.users.map((u) => ({ ...pub(u), balance: balance(u.id) })), purchases: [...db.purchases].reverse(), redemptions: [...db.redemptions].reverse(),
  rewards: db.rewards, promos: db.promos, knowledge: db.knowledge, audit: db.audit.slice(-30).reverse() }));
R("POST", "/api/admin/purchase", "admin", ({ user, body }) => {
  const c = db.users.find((u) => u.email === String(body.email || "").toLowerCase() && u.role === "pelanggan"); if (!c) bad("Pelanggan tidak ditemukan", 404);
  const amount = num(body.amount, 1000), p = { id: uid(), user_id: c.id, email: c.email, amount, points: Math.floor(amount / 1000), status: "menunggu", admin_id: user.id, created_at: now() };
  db.purchases.push(p); save(); return p; });
R("POST", "/api/admin/purchase/:id/:act", "admin", ({ user, params }) => {
  const p = db.purchases.find((x) => x.id === params.id); if (!p) bad("Tidak ditemukan", 404); if (p.status !== "menunggu") bad("Sudah diproses", 409);
  if (params.act === "verify") { p.status = "terverifikasi"; addTx(p.user_id, p.points, "masuk", "Pembelian Rp" + p.amount.toLocaleString("id-ID")); log(user.id, "verifikasi_pembelian", p.id); }
  else if (params.act === "reject") { p.status = "ditolak"; log(user.id, "tolak_pembelian", p.id); } else bad("Aksi tidak dikenal");
  save(); return p; });
R("POST", "/api/admin/redemption/:id/:status", "admin", ({ user, params }) => {
  const r = db.redemptions.find((x) => x.id === params.id); if (!r) bad("Tidak ditemukan", 404);
  if (!["disetujui", "ditolak", "selesai"].includes(params.status) || ["ditolak", "selesai"].includes(r.status)) bad("Perubahan status tidak valid", 409);
  if (params.status === "ditolak") { const rw = db.rewards.find((x) => x.id === r.reward_id); if (rw) rw.stock++; addTx(r.user_id, r.points_used, "masuk", "Pengembalian poin: " + r.reward_name); }
  r.status = params.status; log(user.id, "penukaran_" + params.status, r.id); save(); return r; });
R("POST", "/api/admin/reward", "admin", ({ user, body }) => { const r = { id: uid(), name: str(body.name, 80), description: str(body.description, 300), points_required: num(body.points_required), stock: num(body.stock, 0), is_active: true };
  db.rewards.push(r); log(user.id, "tambah_hadiah", r.id); save(); return r; });
R("POST", "/api/admin/toggle/:kind/:id", "admin", ({ user, params }) => {
  const list = { reward: db.rewards, promo: db.promos, knowledge: db.knowledge }[params.kind]; const x = list && list.find((i) => i.id === params.id); if (!x) bad("Tidak ditemukan", 404);
  x.is_active = !x.is_active; log(user.id, "ubah_status_" + params.kind, x.id); save(); return x; });
R("POST", "/api/admin/promo", "admin", ({ user, body }) => { const p = { id: uid(), title: str(body.title, 80), description: str(body.description, 300), is_active: true }; db.promos.push(p); log(user.id, "tambah_promo", p.id); save(); return p; });
R("POST", "/api/admin/knowledge", "admin", ({ user, body }) => { const d = { id: uid(), title: str(body.title, 100), category: String(body.category || "umum").slice(0, 40), content: str(body.content, 4000), is_active: true, updated_at: now() };
  db.knowledge.push(d); log(user.id, "tambah_knowledge", d.id); save(); return d; });

const KINDS = { reward: () => db.rewards, promo: () => db.promos, knowledge: () => db.knowledge };
const cari1 = (k, id) => { const l = KINDS[k]; const x = l && l().find((i) => i.id === id); if (!x) bad("Data tidak ditemukan", 404); return x; };
R("PUT", "/api/admin/:kind/:id", "admin", ({ user, body, params }) => {
  const x = cari1(params.kind, params.id);
  if (params.kind === "reward") { x.name = str(body.name, 80); x.description = str(body.description, 300); x.points_required = num(body.points_required); x.stock = num(body.stock, 0); }
  else if (params.kind === "promo") { x.title = str(body.title, 80); x.description = str(body.description, 300); }
  else { x.title = str(body.title, 100); x.category = String(body.category || "umum").slice(0, 40); x.content = str(body.content, 4000); x.updated_at = now(); }
  log(user.id, "edit_" + params.kind, x.id); save(); return x; });
R("DELETE", "/api/admin/:kind/:id", "admin", ({ user, params }) => {
  const x = cari1(params.kind, params.id), l = KINDS[params.kind](); l.splice(l.indexOf(x), 1);
  log(user.id, "hapus_" + params.kind, x.id + " " + (x.name || x.title)); save(); return { ok: true }; });

// ---------- server ----------
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css" };
function createServer() {
  load();
  return http.createServer(async (req, res) => {
    const send = (s, o, h = {}) => { res.writeHead(s, { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff", ...h }); res.end(JSON.stringify(o)); };
    try {
      const url = new URL(req.url, "http://x"), p = decodeURIComponent(url.pathname);
      if (!p.startsWith("/api/")) {
        const f = path.join(STATIC, p === "/" ? "index.html" : p);
        if (!f.startsWith(STATIC) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end("Not found"); }
        res.writeHead(200, { "Content-Type": MIME[path.extname(f)] || "application/octet-stream" }); return fs.createReadStream(f).pipe(res);
      }
      let raw = ""; for await (const c of req) { raw += c; if (raw.length > 100000) bad("Permintaan terlalu besar", 413); }
      const body = raw ? JSON.parse(raw) : {};
      for (const r of routes) {
        const m = r.method === req.method && r.re.exec(p); if (!m) continue;
        let user = null;
        if (r.role) { const t = verifyToken((req.headers.authorization || "").replace("Bearer ", "")); user = t && db.users.find((u) => u.id === t.id); if (!user) bad("Silakan login", 401);
          if (r.role === "admin" && user.role !== "admin") bad("Khusus admin", 403); } // role selalu dari database
        return send(200, await r.fn({ body, params: m.groups || {}, user }));
      }
      bad("Endpoint tidak ada", 404);
    } catch (e) { if (!(e instanceof HttpError)) console.error(e); send(e.status || (e instanceof SyntaxError ? 400 : 500), { error: e instanceof HttpError ? e.message : "Terjadi kesalahan pada server" }); }
  });
}
module.exports = { createServer, _t: { b58dec, verifyEd25519, cari, load: () => load(), get db() { return db; } } };
