# NESCAFÉ Rewards (Node.js + Solana Devnet)

Prototype program loyalitas pelanggan dengan alur **Pembelian → Poin → SOL (Solana Devnet)**.
Tidak butuh `npm install` (cukup **Node.js ≥ 18**).

## Menjalankan
- Windows: klik dua kali `run.bat` | Linux/macOS: `./run.sh` | Manual: `node server.js`
- Buka http://localhost:8000
- Admin: `admin@nescafe.id` / `admin123`
- Pelanggan demo: `pelanggan@nescafe.id` / `demo123`

## Mengaktifkan Penukaran Poin → SOL Devnet
1. Buat wallet Treasury (dompet pengirim SOL Devnet):
   ```bash
   node scripts/generate-treasury.js
   ```
2. Salin **Public Address** yang muncul, lalu isi SOL Devnet gratis di https://faucet.solana.com (pilih jaringan **Devnet**).
3. Salin `.env.example` menjadi `.env`, lalu tempel baris `SOLANA_TREASURY_SECRET_B58=...` dari langkah 1.
4. Jalankan ulang `node server.js`.

## Alur Demo
1. **Pembelian → Poin:** Admin input pembelian pelanggan (`Rp1.000 = 1 poin`) lalu klik **Verifikasi**.
2. **Hubungkan Wallet:** Pelanggan buka menu **Wallet**, pasang Phantom (mode **Devnet**), klik **Connect Phantom** lalu **Verifikasi (tanda tangan pesan)**.
3. **Poin → SOL Devnet:** Di menu **Wallet**, masukkan jumlah poin lalu klik **Tukar Poin ke SOL Devnet**. Server otomatis mengirim SOL dari Treasury ke Phantom pelanggan beserta Memo `NESCAFE|CLAIM|<kode>|<poin>pts` dan menampilkan tautan **Solana Explorer**.
4. **Cek Publik:** Kode transaksi di histori bisa dicek di halaman depan tanpa login.
