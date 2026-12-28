# CointMU On-Chain NFT Image Vault (`dweb-nft`)

Platform penyimpanan gambar **100% on-chain** berbasis **ERC-721 + SSTORE2 Chunked Binary Storage** di atas jaringan privat **CointMU (Chain ID `1912`, Geth `1.10.26`)**. Seluruh byte gambar mentah disimpan langsung sebagai bytecode smart contract immutable tanpa IPFS maupun penyimpanan file di server web.

- **Live dWeb URL (LAN)**: `http://<IP-SERVER-LAN>:8001/`
- **RPC Proxy Anti-CORS**: `http://<IP-SERVER-LAN>:8001/rpc` (dan `http://<IP-SERVER-LAN>:8585`)
- **Kontrak Mainnet (`OnChainNFTVault`)**: `0x7A972FcE6bcdFDeC5282086539F53DAEB3a3be5c` (blok `#725049`)

---

## Fitur Utama

- **100% On-Chain Binary Storage (SSTORE2 Chunked)**
  - Memecah gambar otomatis menjadi potongan **16 KB (`16.384 byte`)** per kontrak SSTORE2 immutable (diawali byte `0x00` `STOP`).
  - Mendukung hingga **512 chunk (`8 MB`)** per satu NFT.
  - Verifikasi integritas **byte-for-byte** dengan hash **`keccak256`** saat upload maupun rekonstruksi.
- **Standar Penuh ERC-721 + ERC-721Metadata + ERC-165**
  - `supportsInterface`: `0x01ffc9a7` (ERC-165), `0x80ac58cd` (ERC-721), `0x5b5e139f` (ERC-721Metadata).
  - Untuk gambar `<= 200 KB`, `tokenURI(tokenId)` mengembalikan JSON Base64 lengkap dengan `data:<mimeType>;base64,...` inline langsung dari smart contract.
  - Untuk gambar `> 200 KB`, `tokenURI(tokenId)` tetap mengembalikan JSON Base64 berisi daftar jumlah chunk, total byte, dan `contentHash`.
- **Frontend Minimalis Dark-Mode (Tanpa CDN Eksternal)**
  - Galeri NFT dengan pencarian, filter koleksi, filter kepemilikan, loading chunk paralel via `eth_getCode`, badge `Hash Cocok`, dan download file asli.
  - Studio **Upload & Mint On-Chain**: drag-and-drop, mode **100% Lossless (default)** atau **Kompres WebP opsional**, estimasi gas/biaya CMU live, progress per chunk, serta **Auto-Resume** jika upload multi-chunk terputus.
  - Aksi pemilik: Transfer (`safeTransferFrom`), Burn (`burn`), daftar alamat kontrak chunk SSTORE2, dan viewer `tokenURI()`.
- **Wallet Lokal Non-Custodial + Ekstensi Browser**
  - Impor Private Key (`0x...`) atau 12 kata mnemonic langsung di browser (100% lokal, opsional simpan terenkripsi di `localStorage` dengan PBKDF2-SHA256 + SHA256-CTR + HMAC-SHA256).
  - Tetap mendukung **CointMU Browser Extension (Standalone Mode)** dan **MetaMask / EIP-6963**.

---

## Kompatibilitas Ekosistem [`Cointmu-ORG`](https://github.com/Cointmu-ORG)

| Komponen | Keterangan Kompatibilitas |
|---|---|
| **`CointMU-CLI` (`cmu`)** | Seluruh alur memakai `cmu compile -y`, `cmu test -y`, dan `cmu deploy -n mainnet -y`. |
| **Geth `1.10.26` (Chain ID `1912`)** | Dikompilasi melalui `cmu.config.ts` dengan `evmVersion: "paris"`, `viaIR: true`, optimizer `200`, runtime bytecode `13.392 byte` (`< 24.576`), dan **0 opcode `PUSH0`**. |
| **`CointMU-App` Desktop Client** | Modul NFT bawaan (`src/renderer/src/features/nft`) memindai event `Transfer` ERC-721 serta membaca `name()` dan `tokenURI()` langsung — sehingga NFT di `OnChainNFTVault` (`0x7A972FcE6bcdFDeC5282086539F53DAEB3a3be5c`) langsung kompatibel dengan viewer NFT desktop. |
| **CointMU Browser Extension** | Dideteksi otomatis (`window.ethereum.isCointMU` / EIP-6963). Gunakan **Standalone Mode** untuk menandatangani transaksi mint/transfer/burn. |

---

## Struktur Proyek

```text
dweb-nft/
├── contracts/
│   └── OnChainNFTVault.sol       # Kontrak ERC-721 + SSTORE2 chunked storage
├── deploy/
│   └── 01_deploy.ts              # Deploy + mint Genesis NFT #1 + update config.json
├── deployments/mainnet/
│   └── OnChainNFTVault.json      # Record deployment mainnet (Chain ID 1912)
├── frontend/
│   ├── index.html                # UI Galeri, Upload Studio, Modal Detail & Wallet
│   ├── styles.css                # Tema monochrome dark-mode
│   ├── app.js                    # Logika SSTORE2 getCode, hash check, wallet lokal/ext
│   ├── config.json               # Konfigurasi RPC & alamat kontrak aktif
│   └── vendor/ethers.umd.min.js  # Bundel lokal ethers.js v6 (tanpa CDN)
├── nginx/
│   └── dweb-nft.conf.example     # Template reverse proxy Nginx port 8001 + /rpc CORS
├── test/
│   └── OnChainNFTVault.test.ts   # Pengujian unit Mocha/Chai pada DevNet EDR lokal
├── cmu.config.ts                 # Konfigurasi compiler (paris + viaIR + optimizer)
├── .env.example                  # Template variabel lingkungan (tanpa kunci asli)
└── package.json
```

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Kompilasi smart contract (evmVersion: paris, 0 PUSH0)
npm run compile

# 3. Jalankan unit test di CointMU DevNet lokal
npm test

# 4. Static analysis Solidity
npm run audit

# 5. Deploy ke CointMU mainnet (gunakan session wallet `cmu wallet use` atau env PRIVATE_KEY)
PRIVATE_KEY=0x... cmu deploy -n mainnet -y
```

### Deploy Frontend & Reverse Proxy Nginx

Salin [`nginx/dweb-nft.conf.example`](nginx/dweb-nft.conf.example) ke `/etc/nginx/sites-available/dweb-nft`, sesuaikan `root` dan `<UPSTREAM_RPC_URL>`, aktifkan di `/etc/nginx/sites-enabled/`, lalu jalankan:

```bash
sudo nginx -t && sudo systemctl reload nginx
```

---

## Keamanan & Privasi

- **Jangan pernah commit** file `.env`, `.cmu-session*`, `.cmu-wallets.json`, `cmu.txt`, atau private key asli.
- Data gambar di `OnChainNFTVault` disimpan sebagai bytecode mentah (tanpa enkripsi) di blockchain privat CointMU agar dapat dirender langsung sebagai NFT; siapa pun yang memiliki akses ke RPC jaringan privat dapat membaca byte gambar tersebut.
- Tombol **Burn NFT** menghapus kepemilikan ERC-721 dan menyembunyikan token dari galeri, tetapi bytecode kontrak chunk SSTORE2 bersifat immutable dan tetap tercatat di blockchain.

---

## Lisensi

[MIT](LICENSE)
