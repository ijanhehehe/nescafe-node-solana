// Uji cepat tanpa library: node test.js
const assert = require("assert"), { spawn } = require("child_process"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const dbf = path.join(__dirname, "data", "db.json"); if (fs.existsSync(dbf)) fs.unlinkSync(dbf);
const { _t } = require("./src/app");
process.env.PORT = 8123; const s = require("./src/app").createServer().listen(8123, async () => {
  const call = async (p, m = "GET", b, t) => { const r = await fetch("http://localhost:8123/api" + p, { method: m, headers: { "Content-Type": "application/json", ...(t ? { Authorization: "Bearer " + t } : {}) }, body: b && JSON.stringify(b) }); return { s: r.status, j: await r.json() }; };
  try {
    const A = (await call("/login", "POST", { email: "admin@nescafe.id", password: "admin123" })).j.token;
    const C = (await call("/register", "POST", { name: "Uji", email: "uji@x.id", password: "rahasia1" })).j.token;
    assert.equal((await call("/admin/data", "GET", null, C)).s, 403, "pelanggan tidak boleh ke admin");
    const p = (await call("/admin/purchase", "POST", { email: "uji@x.id", amount: 60000 }, A)).j;
    assert.equal(p.points, 60);
    assert.equal((await call("/me", "GET", null, C)).j.balance, 0, "poin belum masuk sebelum verifikasi");
    await call(`/admin/purchase/${p.id}/verify`, "POST", {}, A);
    assert.equal((await call(`/admin/purchase/${p.id}/verify`, "POST", {}, A)).s, 409, "tidak boleh verifikasi ganda");
    assert.equal((await call("/me", "GET", null, C)).j.balance, 60);
    const rw = (await call("/info")).j.rewards.find((r) => r.points_required === 50);
    assert.equal((await call("/redeem", "POST", { rewardId: rw.id }, C)).s, 200);
    assert.equal((await call("/redeem", "POST", { rewardId: rw.id }, C)).s, 409, "poin tidak cukup");
    const red = (await call("/admin/data", "GET", null, A)).j.redemptions[0];
    await call(`/admin/redemption/${red.id}/ditolak`, "POST", {}, A);
    assert.equal((await call("/me", "GET", null, C)).j.balance, 60, "refund saat ditolak");
    const ref = (await call("/me", "GET", null, C)).j.transactions[0].ref;
    assert.match((await call("/verify/" + ref)).j.label, /SIMULASI/);
    // wallet: tanda tangan Ed25519 asli
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519"), raw = publicKey.export({ format: "der", type: "spki" }).subarray(12);
    const B = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"; let n = BigInt("0x" + raw.toString("hex")), addr = ""; while (n > 0n) { addr = B[Number(n % 58n)] + addr; n /= 58n; } addr = "1".repeat(raw.findIndex((x) => x) < 0 ? 0 : raw.findIndex((x) => x)) + addr;
    const { j: nn } = await call("/wallet/nonce", "POST", { wallet: addr }, C);
    assert.equal((await call("/wallet/link", "POST", { wallet: addr, nonce: nn.nonce, signature: Buffer.alloc(64).toString("base64") }, C)).s, 400, "tanda tangan palsu ditolak");
    const sig = crypto.sign(null, Buffer.from(nn.message), privateKey).toString("base64");
    assert.equal((await call("/wallet/link", "POST", { wallet: addr, nonce: nn.nonce, signature: sig }, C)).s, 200);
    assert.equal((await call("/wallet/link", "POST", { wallet: addr, nonce: nn.nonce, signature: sig }, C)).s, 400, "nonce sekali pakai");
    const nr = (await call("/admin/reward", "POST", { name: "Uji", description: "d", points_required: 10, stock: 3 }, A)).j;
    assert.equal((await call("/admin/reward/" + nr.id, "PUT", { name: "Uji2", description: "d", points_required: 11, stock: 4 }, A)).j.name, "Uji2", "edit hadiah");
    assert.equal((await call("/admin/reward/" + nr.id, "DELETE", null, C)).s, 403, "pelanggan tidak boleh hapus");
    assert.equal((await call("/admin/reward/" + nr.id, "DELETE", null, A)).s, 200);
    assert.equal((await call("/info")).j.rewards.some((r) => r.id === nr.id), false, "hadiah terhapus");
    // RAG
    assert.ok(_t.cari("bagaimana cara menukar poin").length > 0);
    assert.match((await call("/ai/tanya", "POST", { question: "zzzz qqqq" }, C)).j.answer, /belum tersedia/);
    // solana info & base58 sanity check
    const sInfo = (await call("/solana/info", "GET", null, C)).j;
    assert.equal(typeof sInfo.sol_per_100_points, "number", "rate sol harus angka");
    const solMod = require("./src/solana");
    assert.equal(solMod.b58enc(solMod.b58dec(addr)), addr, "base58 roundtrip");
    console.log("SEMUA TES LULUS");
  } catch (e) { console.error("GAGAL:", e.message); process.exitCode = 1; } finally { s.close(); fs.existsSync(dbf) && fs.unlinkSync(dbf); }
});
