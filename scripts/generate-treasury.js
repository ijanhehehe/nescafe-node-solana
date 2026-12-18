// Jalankan: node scripts/generate-treasury.js
// Membuat keypair Solana Devnet baru untuk Treasury Wallet (tanpa npm install)
const crypto = require("crypto");
const { b58enc } = require("../src/solana");

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const pubRaw = publicKey.export({ format: "der", type: "spki" }).subarray(12); // 32 byte
const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
const seed = pkcs8.subarray(pkcs8.length - 32); // 32 byte
const secret64 = Buffer.concat([seed, pubRaw]);

console.log("=== TREASURY WALLET SOLANA DEVNET BARU ===");
console.log("Public Address (isi SOL gratis di https://faucet.solana.com):");
console.log(b58enc(pubRaw));
console.log("\nSalin baris di bawah ini ke file .env (JANGAN dibagikan / di-commit):");
console.log("SOLANA_TREASURY_SECRET_B58=" + b58enc(secret64));
