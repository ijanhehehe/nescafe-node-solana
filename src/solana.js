const crypto = require("crypto");

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const SYSTEM_PROGRAM_ID = Buffer.alloc(32, 0); // 11111111111111111111111111111111
const MEMO_PROGRAM_STR = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";

function b58enc(buf) {
  let n = BigInt("0x" + (Buffer.from(buf).toString("hex") || "00"));
  let out = "";
  while (n > 0n) {
    out = B58[Number(n % 58n)] + out;
    n /= 58n;
  }
  let lead = 0;
  for (const b of buf) { if (b === 0) lead++; else break; }
  return "1".repeat(lead) + out;
}

function b58dec(s) {
  let n = 0n;
  for (const c of String(s || "")) {
    const i = B58.indexOf(c);
    if (i < 0) throw new Error("Alamat/kunci Base58 tidak valid");
    n = n * 58n + BigInt(i);
  }
  let h = n.toString(16);
  if (h.length % 2) h = "0" + h;
  const lead = (String(s || "").match(/^1*/) || [""])[0].length;
  return Buffer.concat([Buffer.alloc(lead), Buffer.from(h === "00" ? "" : h, "hex")]);
}

function compactU16(v) {
  const out = [];
  let rem = v;
  for (;;) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) { out.push(elem); break; }
    out.push(elem | 0x80);
  }
  return Buffer.from(out);
}

// Bangun KeyPair Ed25519 dari secret key 64-byte Solana (Base58) atau seed 32-byte (hex)
function loadTreasury() {
  const b58 = (process.env.SOLANA_TREASURY_SECRET_B58 || "").trim();
  const hex = (process.env.SOLANA_TREASURY_SEED_HEX || "").trim();
  if (!b58 && !hex) return null;
  let seed;
  if (b58) {
    const raw = b58dec(b58);
    if (raw.length === 64) seed = raw.subarray(0, 32);
    else if (raw.length === 32) seed = raw;
    else throw new Error("SOLANA_TREASURY_SECRET_B58 harus 32 atau 64 byte");
  } else {
    seed = Buffer.from(hex, "hex");
    if (seed.length !== 32) throw new Error("SOLANA_TREASURY_SEED_HEX harus 32 byte (64 hex char)");
  }
  // PKCS#8 DER prefix untuk Ed25519 private key (RFC 8410)
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  const privKey = crypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  const pubKeyDer = crypto.createPublicKey(privKey).export({ format: "der", type: "spki" });
  const pubBytes = pubKeyDer.subarray(12); // 32-byte raw Ed25519 public key
  return { privKey, pubBytes, pubBase58: b58enc(pubBytes) };
}

async function rpcCall(rpcUrl, method, params) {
  const r = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
  return j.result;
}

async function getSolBalance(rpcUrl, pubBase58) {
  const res = await rpcCall(rpcUrl, "getBalance", [pubBase58, { commitment: "confirmed" }]);
  return { lamports: res.value, sol: res.value / 1e9 };
}

// Bangun, tandatangani, dan kirim transaksi SystemProgram.transfer + Memo ke Solana Devnet
async function sendSolTransfer({ rpcUrl, treasury, toAddress, lamports, memoText }) {
  const toBytes = b58dec(toAddress);
  if (toBytes.length !== 32) throw new Error("Alamat wallet tujuan tidak valid");
  const amt = BigInt(lamports);
  if (amt <= 0n) throw new Error("Jumlah lamports harus > 0");

  const bhRes = await rpcCall(rpcUrl, "getLatestBlockhash", [{ commitment: "confirmed" }]);
  const blockhashBytes = b58dec(bhRes.value.blockhash);

  // Account keys (legacy transaction):
  // 0: from (signer, writable)
  // 1: to (writable)
  // 2: SystemProgram (readonly)
  // 3: MemoProgram (readonly) - opsional
  const useMemo = !!memoText;
  const memoBytes = useMemo ? b58dec(MEMO_PROGRAM_STR) : null;
  const keys = useMemo
    ? [treasury.pubBytes, toBytes, SYSTEM_PROGRAM_ID, memoBytes]
    : [treasury.pubBytes, toBytes, SYSTEM_PROGRAM_ID];

  // Header: numRequiredSignatures=1, numReadonlySignedAccounts=0, numReadonlyUnsignedAccounts=(useMemo?2:1)
  const header = Buffer.from([1, 0, useMemo ? 2 : 1]);

  // Instruksi 1: SystemProgram::Transfer (index 2, data: u32 LE=2 + u64 LE=lamports)
  const transferData = Buffer.alloc(12);
  transferData.writeUInt32LE(2, 0);
  transferData.writeBigUInt64LE(amt, 4);
  const ixTransfer = Buffer.concat([
    Buffer.from([2]),              // programIdIndex = SystemProgram
    compactU16(2), Buffer.from([0, 1]), // accounts: [from, to]
    compactU16(transferData.length), transferData,
  ]);

  const instructions = [ixTransfer];
  if (useMemo) {
    const md = Buffer.from(String(memoText), "utf8");
    const ixMemo = Buffer.concat([
      Buffer.from([3]),            // programIdIndex = MemoProgram
      compactU16(1), Buffer.from([0]), // signer account
      compactU16(md.length), md,
    ]);
    instructions.push(ixMemo);
  }

  const message = Buffer.concat([
    header,
    compactU16(keys.length),
    ...keys,
    blockhashBytes,
    compactU16(instructions.length),
    ...instructions,
  ]);

  const signature = crypto.sign(null, message, treasury.privKey); // 64 bytes
  const txBytes = Buffer.concat([compactU16(1), signature, message]);
  const txB64 = txBytes.toString("base64");

  const sig = await rpcCall(rpcUrl, "sendTransaction", [
    txB64,
    { encoding: "base64", preflightCommitment: "confirmed" },
  ]);
  return { signature: sig, blockhash: bhRes.value.blockhash };
}

module.exports = { b58enc, b58dec, loadTreasury, getSolBalance, sendSolTransfer, rpcCall };
