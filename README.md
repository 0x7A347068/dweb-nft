# CointMU On-Chain NFT Image Vault (`dweb-nft`)

Platform penyimpanan gambar **100% on-chain** berbasis **ERC-721 + SSTORE2 Chunked Binary Storage** di atas jaringan privat **CointMU (Chain ID `1912`, Geth `1.10.26`)**. Seluruh byte gambar mentah disimpan langsung sebagai bytecode smart contract immutable tanpa IPFS maupun penyimpanan file di server web.

- **URL Akses (contoh LAN)**: `http://<IP-SERVER-LAN>:8001/` *(sangat disarankan menggunakan HTTPS pada produksi/LAN bersama — lihat bagian [Nginx & HTTPS](#deploy-frontend--reverse-proxy-nginx))*
- **RPC Proxy Same-Origin**: `http://<IP-SERVER-LAN>:8001/rpc` *(reverse proxy ke node Geth lokal `127.0.0.1:8585`, tidak perlu membuka port RPC langsung ke LAN)*
- **Kontrak Mainnet v1.0 (`OnChainNFTVault`)**: `0x7A972FcE6bcdFDeC5282086539F53DAEB3a3be5c` (blok `#725049`)

> **Catatan Versi Kontrak (`v1.0` live vs `v1.1` source di `main`):** Kontrak mainnet yang sedang aktif (`0x7A972FcE...3be5c`) adalah rilis [`v1.0.0`](../../releases/tag/v1.0.0) agar NFT yang sudah di-mint tetap utuh. Branch `main` (`v1.1`) sudah menyertakan whitelist MIME raster-only, optimasi gas assembly Base64, format `tokenURI()` `data:application/json;utf8,...` dengan batas inline `64 KB`, dan placeholder SVG untuk file `> 64 KB` bagi deployment baru berikutnya.

---

## Pratinjau Antarmuka

| Galeri NFT On-Chain (SSTORE2 Parallel Reconstruction) | Studio Upload & Mint On-Chain (100% Lossless / WebP) |
|---|---|
| ![Galeri NFT On-Chain](docs/screenshots/gallery.png) | ![Studio Upload & Mint On-Chain](docs/screenshots/mint-studio.png) |

---

## Fitur Utama

- **100% On-Chain Binary Storage (SSTORE2 Chunked)**
  - Memecah gambar otomatis menjadi potongan **16 KB (`16.384 byte`)** per kontrak SSTORE2 immutable (diawali byte `0x00` `STOP`).
  - Mendukung hingga **512 chunk (`8 MB`)** per satu NFT.
  - Verifikasi integritas **byte-for-byte** dengan hash **`keccak256`** saat upload maupun rekonstruksi paralel melalui `eth_getCode`.
- **Standar Penuh ERC-721 + ERC-721Metadata + ERC-165**
  - `supportsInterface`: `0x01ffc9a7` (ERC-165), `0x80ac58cd` (ERC-721), `0x5b5e139f` (ERC-721Metadata).
  - Pada kontrak `v1.1` (`main`):
    - Gambar `<= 64 KB` (`65.536 byte`): `tokenURI(tokenId)` mengembalikan `data:application/json;utf8,{...}` dengan gambar inline `data:<mimeType>;base64,...` (encoder Base64 assembly tanpa double-encoding agar hemat gas di Geth `1.10.26`).
    - Gambar `> 64 KB` atau upload belum final: `tokenURI(tokenId)` tetap mengembalikan JSON valid dengan **SVG placeholder** ringkas (`COINTMU VAULT #<id>`, total byte, jumlah chunk) beserta field `storage`, `chunkCount`, `totalBytes`, dan `contentHash`.
  - Pada kontrak `v1.0` live (`0x7A972FcE...3be5c`): gambar besar dapat melampaui `rpc.gascap` default Geth `1.10.26` pada pemanggilan `tokenURI()`, namun frontend `dweb-nft` tetap menampilkan gambar utuh melalui pembacaan paralel `eth_getCode` dan fallback metadata client.
- **Keamanan Upload (Anti-XSS)**
  - Frontend dan smart contract `v1.1` menerapkan **whitelist ketat format gambar raster aman**: `image/png`, `image/jpeg`, `image/webp`, `image/gif`, dan `image/avif`.
  - Format `image/svg+xml` ditolak saat upload untuk mencegah serangan Stored XSS.
  - Seluruh metadata NFT dirender dengan `textContent` (bukan `innerHTML`).
- **Frontend Minimalis Dark-Mode (Tanpa CDN Eksternal)**
  - Galeri NFT dengan pencarian, filter koleksi, filter kepemilikan, badge `Hash Cocok ✓`, dan download file asli.
  - Studio **Upload & Mint On-Chain**: drag-and-drop, mode **100% Lossless (default)** atau **Kompres WebP opsional**, estimasi gas/biaya CMU live, peringatan otomatis saat ekstensi browser dipakai untuk `> 10` chunk, progress per chunk, serta **Auto-Resume** jika upload multi-chunk terputus.
  - Aksi pemilik: Transfer (`safeTransferFrom`), Burn (`burn`), daftar alamat kontrak chunk SSTORE2, dan viewer `tokenURI()`.
- **Wallet Lokal Non-Custodial (Web3 Keystore v3) + Ekstensi Browser**
  - Mode default **Session-Only** (private key hanya disimpan di memori JS dan langsung hilang saat tab ditutup).
  - Opsi "Simpan di browser" menggunakan standar **Web3 Keystore v3** bawaan `ethers.Wallet.encrypt()` / `ethers.Wallet.fromEncryptedJson()` (menggantikan enkripsi kustom v1).
  - Menampilkan peringatan keamanan apabila halaman dibuka melalui `http://` biasa di luar `localhost`.
  - Mendukung **CointMU Browser Extension (Standalone Mode)** dan **MetaMask / EIP-6963**.

---

## Kompatibilitas Ekosistem [`Cointmu-ORG`](https://github.com/Cointmu-ORG)

| Komponen | Keterangan Kompatibilitas |
|---|---|
| **`CointMU-CLI` (`cmu`)** | Seluruh alur memakai `cmu compile`, `cmu test -y`, dan `cmu deploy -n mainnet -y` (atau `-g`). |
| **Geth `1.10.26` (Chain ID `1912`)** | Dikompilasi melalui `cmu.config.ts` dengan `evmVersion: "paris"`, `viaIR: true`, optimizer `200`, runtime bytecode `< 24.576 byte`, dan **0 opcode `PUSH0`**. |
| **`CointMU-App` Desktop Client** | Modul NFT bawaan (`src/renderer/src/features/nft`) memindai event `Transfer` ERC-721 serta membaca `name()` dan `tokenURI()` langsung. **Catatan batas ukuran:** preview gambar otomatis di `CointMU-App` berlaku untuk gambar **≤ 64 KB** (pada kontrak `v1.1`). Untuk gambar **> 64 KB**, `CointMU-App` menampilkan placeholder SVG ringkas dari `tokenURI()` dan gambar penuh dibuka lewat frontend `dweb-nft` (via pembacaan paralel `eth_getCode`). |
| **CointMU Browser Extension** | Dideteksi otomatis (`window.ethereum.isCointMU` / EIP-6963). Gunakan **Standalone Mode** untuk menandatangani transaksi mint/transfer/burn. Untuk upload `> 10` chunk, setiap chunk memerlukan satu konfirmasi pop-up ekstensi. |

---

## Integritas Bundel Vendor (`ethers.js`)

Frontend tidak memuat CDN eksternal dan menyertakan bundel lokal yang disalin langsung dari `node_modules/ethers`:

- **File**: `frontend/vendor/ethers.umd.min.js`
- **Paket terkunci**: `ethers@6.18.0` (di-pin eksak di `package.json` & dikunci deterministik di `package-lock.json`)
- **Ukuran**: `526.551 byte`
- **SHA-256**: `532950515FD29AE9F7A21CEB2B68100815024D7944C3D5A92246D5B900BD703B`

Untuk menyalin ulang dan memverifikasi checksum setelah `npm ci`:

```bash
npm run sync:vendor
```

CI GitHub Actions juga memverifikasi kesamaan byte-for-byte antara `node_modules/ethers/dist/ethers.umd.min.js` dan `frontend/vendor/ethers.umd.min.js` pada setiap push dan pull request. File ini ditandai `linguist-vendored` pada `.gitattributes` agar statistik bahasa GitHub tetap akurat.

---

## Struktur Proyek

```text
dweb-nft/
├── .github/workflows/ci.yml      # CI: compile, cek bytecode/PUSH0, test, solhint, node --check
├── .gitattributes                # Menandai vendor & deployments untuk GitHub Linguist
├── contracts/
│   └── OnChainNFTVault.sol       # Kontrak ERC-721 + SSTORE2 chunked storage (whitelist raster)
├── deploy/
│   └── 01_deploy.ts              # Deploy + mint Genesis PNG #1 + tulis frontend/config.json
├── deployments/mainnet/
│   └── OnChainNFTVault.json      # Record deployment mainnet (alamat, txHash, block, codeHash)
├── docs/screenshots/
│   ├── gallery.png               # Pratinjau UI Galeri NFT On-Chain
│   └── mint-studio.png           # Pratinjau UI Studio Upload & Mint On-Chain
├── frontend/
│   ├── index.html                # UI Galeri, Upload Studio, Modal Detail & Wallet
│   ├── styles.css                # Tema monochrome dark-mode
│   ├── app.js                    # Logika SSTORE2 getCode, Web3 Keystore v3, MIME whitelist
│   ├── config.example.json       # Template konfigurasi publik (tanpa IP internal)
│   ├── config.json               # Konfigurasi lokal/server (DI-GITIGNORE)
│   └── vendor/ethers.umd.min.js  # Bundel lokal ethers@6.18.0 (tanpa CDN)
├── nginx/
│   └── dweb-nft.conf.example     # Template reverse proxy Nginx + CSP + rate limit + HTTPS
├── scripts/
│   └── sync-vendor.mjs           # Salin ethers.umd.min.js & cetak checksum SHA-256
├── test/
│   └── OnChainNFTVault.test.ts   # Pengujian unit, whitelist MIME & benchmark gas 60 KB / 70 KB
├── cmu.config.ts                 # Konfigurasi compiler (paris + viaIR + optimizer)
├── .env.example                  # Template variabel lingkungan (tanpa kunci asli)
├── package.json
└── package-lock.json             # Lockfile deterministik untuk npm ci & verifikasi vendor
```

---

## Prasyarat

- **Node.js `>= 22`** dan **npm**
- **`CointMU-CLI` (`cmu`)** terpasang global: `npm install -g cointmu-cli`
- Akses RPC ke node **CointMU (Chain ID `1912`, Geth `1.10.26`)** — disarankan bind lokal `127.0.0.1:8585` di belakang reverse proxy Nginx
- *(Opsional untuk hosting produksi)* **Nginx** dengan sertifikat **TLS/HTTPS** (`mkcert` untuk LAN atau Let's Encrypt / Cloudflare Tunnel untuk domain publik)

---

## Quick Start

```bash
# 1. Install dependencies secara deterministik & verifikasi vendor ethers.js
npm ci
npm run sync:vendor

# 2. Siapkan file konfigurasi lokal (jangan commit keduanya)
cp .env.example .env
chmod 600 .env
cp frontend/config.example.json frontend/config.json

# 3. Kompilasi smart contract (evmVersion: paris, viaIR, 0 PUSH0)
npm run compile

# 4. Jalankan unit test di CointMU DevNet lokal (termasuk benchmark gas 60 KB & 70 KB)
npm test -- -y

# 5. Static analysis Solidity & cek sintaks frontend
npx solhint "contracts/**/*.sol"
npm run check:frontend

# 6. Deploy ke CointMU mainnet (aman: hindari mengetik PRIVATE_KEY di baris perintah)
cmu wallet use <NAMA_WALLET_ANDA>
CMU_RPC_URL="http://127.0.0.1:8585" cmu deploy -n mainnet -y
# Alternatif menggunakan profil jaringan global cmu:
# cmu deploy -g -n mainnet -y

# 7. (Opsional) Uji frontend secara lokal
npx serve frontend
```

> **Jangan** menjalankan `PRIVATE_KEY=0x... cmu deploy ...` langsung di terminal karena kunci privat akan terekam plain-text di riwayat shell (`~/.bash_history` / `~/.zsh_history`) dan terlihat di daftar proses sistem. Selalu gunakan file `.env` (`chmod 600 .env`) atau session wallet `cmu wallet use`.

---

## Deploy Frontend & Reverse Proxy Nginx

1. **Tambahkan `limit_req_zone` di konteks `http {}`** (mis. `/etc/nginx/conf.d/dweb-nft-ratelimit.conf`):

   ```nginx
   limit_req_zone $binary_remote_addr zone=dweb_nft_rpc:10m rate=20r/s;
   ```

2. **Salin template Nginx & sesuaikan placeholder** (`<SERVER_NAME_OR_DOMAIN>` dan `root /path/to/dweb-nft/frontend`):

   ```bash
   sudo cp nginx/dweb-nft.conf.example /etc/nginx/sites-available/dweb-nft
   sudo ln -s /etc/nginx/sites-available/dweb-nft /etc/nginx/sites-enabled/dweb-nft
   ```

3. **Pastikan permission baca untuk user `www-data`** (tanpa memberi akses tulis):

   ```bash
   chmod 755 /path/to/dweb-nft /path/to/dweb-nft/frontend
   chmod -R a+rX /path/to/dweb-nft/frontend
   ```

4. **Aktifkan HTTPS/TLS** (wajib jika pengguna memasukkan private key atau mnemonic di browser):
   - Untuk LAN privat: buat sertifikat lokal menggunakan [`mkcert`](https://github.com/FiloSottile/mkcert), pasang pada blok `listen 443 ssl http2;`, lalu aktifkan blok redirect HTTP → HTTPS.
   - Untuk domain publik: gunakan Let's Encrypt (`certbot`) atau Cloudflare Tunnel.
   - Pastikan `Access-Control-Allow-Origin` pada `/rpc` hanya mengizinkan origin frontend Anda (bukan `*`), dan bind RPC Geth hanya ke `127.0.0.1:8585`.

5. **Validasi & reload Nginx**:

   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   ```

---

## Keamanan & Privasi

- **Jangan pernah commit** file `.env`, `frontend/config.json`, `.cmu-session*`, `.cmu-wallets.json`, `cmu.txt`, atau private key asli.
- Sebelum memublikasikan repositori atau push ke branch utama, pindai riwayat commit secara lokal:

  ```bash
  git log -p | grep -iE "private_key|mnemonic|0x[a-fA-F0-9]{64}"
  ```

- Data gambar di `OnChainNFTVault` disimpan sebagai bytecode mentah (tanpa enkripsi) di blockchain privat CointMU agar dapat dirender langsung sebagai NFT; siapa pun yang memiliki akses ke RPC jaringan privat dapat membaca byte gambar tersebut.
- Tombol **Burn NFT** menghapus kepemilikan ERC-721 dan menyembunyikan token dari galeri, tetapi bytecode kontrak chunk SSTORE2 bersifat immutable dan tetap tercatat di blockchain.

---

## Lisensi

[MIT](LICENSE)
