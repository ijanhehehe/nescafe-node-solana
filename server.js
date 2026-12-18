/* NESCAFÉ Rewards - jalankan: node server.js  ->  http://localhost:8000 (tanpa npm install) */
const fs = require("fs"), path = require("path");
const envFile = path.join(__dirname, ".env");
if (fs.existsSync(envFile)) for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const m = /^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
  if (m && !line.trim().startsWith("#") && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
}
const { createServer } = require("./src/app");
const port = Number(process.env.PORT || 8000);
createServer().listen(port, "127.0.0.1", () => {
  console.log(`NESCAFÉ Rewards berjalan di http://localhost:${port}`);
  console.log("Admin: admin@nescafe.id / admin123 | Pelanggan demo: pelanggan@nescafe.id / demo123");
  console.log(process.env.GROQ_API_KEY ? "AI Groq aktif." : "AI Groq belum aktif: isi GROQ_API_KEY di file .env");
});
