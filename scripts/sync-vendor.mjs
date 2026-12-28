import crypto from "crypto";
import fs from "fs";
import path from "path";

const rootDir = process.cwd();
const srcPath = path.join(rootDir, "node_modules", "ethers", "dist", "ethers.umd.min.js");
const pkgPath = path.join(rootDir, "node_modules", "ethers", "package.json");
const destDir = path.join(rootDir, "frontend", "vendor");
const destPath = path.join(destDir, "ethers.umd.min.js");

if (!fs.existsSync(srcPath)) {
  console.error(`File tidak ditemukan: ${srcPath}`);
  console.error("Jalankan `npm install` terlebih dahulu sebelum `npm run sync:vendor`.");
  process.exit(1);
}

fs.mkdirSync(destDir, { recursive: true });
fs.copyFileSync(srcPath, destPath);

const bytes = fs.readFileSync(destPath);
const sha256 = crypto.createHash("sha256").update(bytes).digest("hex").toUpperCase();
const version = fs.existsSync(pkgPath) ? JSON.parse(fs.readFileSync(pkgPath, "utf8")).version : "unknown";

console.log(`Synced ethers@${version} -> frontend/vendor/ethers.umd.min.js`);
console.log(`Size   : ${bytes.length} bytes`);
console.log(`SHA-256: ${sha256}`);
