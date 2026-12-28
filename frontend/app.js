"use strict";

const ABI = [
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function totalMinted() view returns (uint256)",
  "function activeTokenCount() view returns (uint256)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getTokenMeta(uint256 _tokenId) view returns (tuple(uint256 tokenId, address creator, address currentOwner, uint32 width, uint32 height, uint32 totalBytes, uint16 expectedChunks, uint16 uploadedChunks, bool finalized, bool burned, uint256 createdAt, bytes32 contentHash, string name, string description, string collection, string mimeType))",
  "function getAllActiveTokens() view returns (tuple(uint256 tokenId, address creator, address currentOwner, uint32 width, uint32 height, uint32 totalBytes, uint16 expectedChunks, uint16 uploadedChunks, bool finalized, bool burned, uint256 createdAt, bytes32 contentHash, string name, string description, string collection, string mimeType)[])",
  "function getChunkPointers(uint256 _tokenId) view returns (address[])",
  "function getImageBytes(uint256 _tokenId) view returns (bytes)",
  "function tokenURI(uint256 _tokenId) view returns (string)",
  "function mintWithFirstChunk(tuple(string name, string description, string collection, string mimeType, uint32 width, uint32 height, uint32 totalBytes, uint16 expectedChunks, bytes32 contentHash) _input, bytes _firstChunk) returns (uint256)",
  "function appendChunk(uint256 _tokenId, uint16 _chunkIndex, bytes _chunkData)",
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "function burn(uint256 _tokenId)",
  "event TokenMinted(uint256 indexed tokenId, address indexed creator, string name, string collection, string mimeType, uint32 totalBytes, uint16 expectedChunks, bytes32 contentHash)",
  "event ChunkStored(uint256 indexed tokenId, uint16 indexed chunkIndex, address pointer, uint256 byteLength)",
  "event TokenFinalized(uint256 indexed tokenId, bytes32 contentHash, uint32 totalBytes)",
  "event TokenBurned(uint256 indexed tokenId, address indexed burner)"
];

const LOCAL_WALLET_STORAGE_KEY = "cointmu_nft_local_wallet_v1";
const ALLOWED_UPLOAD_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif"
]);
// Includes legacy image/svg+xml only for displaying/downloading v1.0 tokens already minted on-chain.
const MIME_TO_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/bmp": "bmp"
};

const state = {
  config: null,
  readProvider: null,
  readContract: null,
  gasPriceWei: 1000000007n,
  chunkSize: 16384,
  tokens: [],
  filterMode: "all",
  selectedCollection: "ALL",
  // Image reconstruction cache: tokenId -> { blobUrl, bytes, mimeType, hashMatch, pointers, error }
  imageCache: new Map(),
  loadingSet: new Set(),
  // Upload / Mint state
  rawFile: null,
  rawFileBytes: null,
  rawFileDims: { width: 0, height: 0 },
  prepared: null,        // { bytes, mimeType, width, height, contentHash, expectedChunks, filename }
  previewUrl: null,
  resumeToken: null,     // TokenMeta when resuming an incomplete mint
  isMinting: false,
  lastMintedTokenId: null,
  // Detail modal
  activeDetailToken: null,
  // Wallet state
  injectedProvider: null,
  walletProviderName: null,
  walletAddress: null,
  walletChainId: null,
  browserProvider: null,
  signer: null,
  eip6963Providers: []
};

const $ = (id) => document.getElementById(id);

/* =========================================================
   Formatting & UI Helpers
   ========================================================= */
function shortAddr(addr) {
  if (!addr || addr.length < 12) return addr || "—";
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

function safeSlug(name) {
  return String(name || "nft").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "nft";
}

function showNotice(text) {
  $("notice-text").textContent = text;
  $("notice-bar").hidden = false;
}
function hideNotice() {
  $("notice-bar").hidden = true;
}

function showToast(title, message, type = "info", duration = 5000) {
  const stack = $("toast-stack");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  const t = document.createElement("div");
  t.className = "toast-title";
  t.textContent = title;
  const m = document.createElement("div");
  m.className = "toast-msg";
  m.textContent = message;
  el.append(t, m);
  stack.appendChild(el);
  setTimeout(() => el.remove(), duration);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    showToast("Disalin", text.length > 60 ? `${text.slice(0, 60)}...` : text, "success", 2200);
  } catch {
    showToast("Gagal menyalin", "Salin manual dari layar.", "warn", 2500);
  }
}

function parseError(err) {
  const msg = String(err?.shortMessage || err?.reason || err?.message || err || "Terjadi kesalahan");
  if (msg.includes("Signing is not supported in desktop mode yet")) {
    return "CointMU Extension sedang di Desktop Mode (hanya baca). Pindah ke Standalone Mode atau pakai Wallet Lokal.";
  }
  if (err?.code === 4001 || msg.toLowerCase().includes("user rejected") || msg.toLowerCase().includes("denied")) {
    return "Transaksi dibatalkan di wallet.";
  }
  return msg;
}

function openModal(id) { $(id).hidden = false; }
function closeAllModals() {
  document.querySelectorAll(".modal-backdrop").forEach((m) => (m.hidden = true));
}
function switchView(name) {
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${name}`));
}

/* =========================================================
   RPC, Config & On-Chain Loading
   ========================================================= */
async function loadConfig() {
  const res = await fetch(`./config.json?t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Gagal memuat config.json (${res.status})`);
  state.config = await res.json();
  state.chunkSize = Number(state.config.chunkSizeBytes || 16384);

  const proxyUrl = new URL(state.config.rpcProxyPath || "/rpc", window.location.origin).href;
  state.readProvider = new ethers.JsonRpcProvider(proxyUrl, state.config.chainId, {
    staticNetwork: ethers.Network.from(state.config.chainId)
  });
  state.readContract = new ethers.Contract(state.config.contractAddress, ABI, state.readProvider);

  $("info-contract").textContent = state.config.contractAddress;
  $("guide-rpc").textContent = state.config.directRpcUrl || proxyUrl;
}

function normalizeToken(t) {
  return {
    tokenId: Number(t.tokenId),
    creator: t.creator,
    currentOwner: t.currentOwner,
    width: Number(t.width),
    height: Number(t.height),
    totalBytes: Number(t.totalBytes),
    expectedChunks: Number(t.expectedChunks),
    uploadedChunks: Number(t.uploadedChunks),
    finalized: Boolean(t.finalized),
    burned: Boolean(t.burned),
    createdAt: Number(t.createdAt),
    contentHash: t.contentHash,
    name: t.name,
    description: t.description,
    collection: t.collection || "Personal",
    mimeType: t.mimeType
  };
}

async function syncFromChain() {
  try {
    const [blockNum, feeData, activeRaw] = await Promise.all([
      state.readProvider.getBlockNumber(),
      state.readProvider.getFeeData().catch(() => null),
      state.readContract.getAllActiveTokens()
    ]);

    if (feeData?.gasPrice && feeData.gasPrice > 0n) {
      state.gasPriceWei = feeData.gasPrice;
    }

    state.tokens = Array.from(activeRaw).map(normalizeToken).sort((a, b) => b.tokenId - a.tokenId);

    $("net-dot").className = "status-dot online";
    $("net-label").textContent = `CointMU ${state.config.chainId} · #${blockNum.toLocaleString("id-ID")}`;

    const totalBytes = state.tokens.reduce((acc, t) => acc + t.totalBytes, 0);
    const totalChunks = state.tokens.reduce((acc, t) => acc + t.uploadedChunks, 0);
    $("stat-total-nft").textContent = String(state.tokens.length);
    $("stat-total-bytes").textContent = formatBytes(totalBytes);
    $("stat-total-chunks").textContent = String(totalChunks);

    renderCollectionChips();
    renderResumeBanner();
    renderGallery();
    updateWalletUI();
    updateFileCostSpecs();
  } catch (err) {
    console.error(err);
    $("net-dot").className = "status-dot offline";
    $("net-label").textContent = "RPC Offline";
    showNotice("Gagal membaca node CointMU melalui proxy /rpc. Pastikan Anda terhubung ke jaringan node dan reverse proxy aktif.");
  }
}

/* =========================================================
   SSTORE2 Parallel Image Reconstruction + Hash Verification
   ========================================================= */
async function reconstructTokenImage(token) {
  const cached = state.imageCache.get(token.tokenId);
  if (cached && cached.uploadedChunks === token.uploadedChunks && cached.bytes) {
    return cached;
  }
  if (state.loadingSet.has(token.tokenId)) return null;
  state.loadingSet.add(token.tokenId);

  try {
    const pointers = Array.from(await state.readContract.getChunkPointers(token.tokenId));
    // Fetch all chunk contract bytecodes in parallel via eth_getCode (no eth_call gas limit!)
    const codes = await Promise.all(pointers.map((ptr) => state.readProvider.getCode(ptr)));
    const chunkArrays = codes.map((hex) => {
      const arr = ethers.getBytes(hex);
      return arr.length > 1 ? arr.slice(1) : new Uint8Array(0); // strip 0x00 STOP prefix byte
    });
    const totalLen = chunkArrays.reduce((s, a) => s + a.length, 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of chunkArrays) {
      merged.set(part, offset);
      offset += part.length;
    }

    const computedHash = ethers.keccak256(merged);
    const hashMatch = token.finalized && computedHash.toLowerCase() === token.contentHash.toLowerCase();
    const blob = new Blob([merged], { type: token.mimeType || "application/octet-stream" });
    const blobUrl = URL.createObjectURL(blob);

    // Revoke previous blob URL if replaced
    if (cached?.blobUrl) URL.revokeObjectURL(cached.blobUrl);

    const entry = {
      blobUrl,
      bytes: merged,
      mimeType: token.mimeType,
      hashMatch,
      computedHash,
      pointers,
      uploadedChunks: token.uploadedChunks,
      error: null
    };
    state.imageCache.set(token.tokenId, entry);
    return entry;
  } catch (err) {
    console.error(`Failed loading token #${token.tokenId}:`, err);
    const entry = {
      blobUrl: null,
      bytes: null,
      hashMatch: false,
      pointers: [],
      uploadedChunks: token.uploadedChunks,
      error: parseError(err)
    };
    state.imageCache.set(token.tokenId, entry);
    return entry;
  } finally {
    state.loadingSet.delete(token.tokenId);
  }
}

/* =========================================================
   Gallery Rendering
   ========================================================= */
function renderCollectionChips() {
  const wrap = $("collection-chips");
  wrap.innerHTML = "";
  const counts = new Map();
  state.tokens.forEach((t) => counts.set(t.collection, (counts.get(t.collection) || 0) + 1));
  if (counts.size <= 1 && state.selectedCollection === "ALL") return;

  const makeChip = (label, value, count) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "col-chip" + (state.selectedCollection === value ? " active" : "");
    btn.textContent = `${label} (${count})`;
    btn.addEventListener("click", () => {
      state.selectedCollection = value;
      renderCollectionChips();
      renderGallery();
    });
    return btn;
  };

  wrap.appendChild(makeChip("Semua Koleksi", "ALL", state.tokens.length));
  counts.forEach((cnt, col) => wrap.appendChild(makeChip(col, col, cnt)));
}

function renderResumeBanner() {
  const banner = $("resume-banner");
  const list = $("resume-banner-list");
  list.innerHTML = "";

  if (!state.walletAddress) {
    banner.hidden = true;
    return;
  }

  const pending = state.tokens.filter(
    (t) => !t.finalized && t.currentOwner.toLowerCase() === state.walletAddress.toLowerCase()
  );
  if (pending.length === 0) {
    banner.hidden = true;
    return;
  }

  banner.hidden = false;
  pending.forEach((t) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-sm btn-outline";
    btn.textContent = `Lanjutkan #${t.tokenId} (${t.uploadedChunks}/${t.expectedChunks})`;
    btn.addEventListener("click", () => startResumeMode(t));
    list.appendChild(btn);
  });
}

function getFilteredTokens() {
  const q = ($("gallery-search").value || "").trim().toLowerCase();
  return state.tokens.filter((t) => {
    if (state.filterMode === "mine") {
      if (!state.walletAddress || t.currentOwner.toLowerCase() !== state.walletAddress.toLowerCase()) return false;
    } else if (state.filterMode === "pending") {
      if (t.finalized) return false;
    }
    if (state.selectedCollection !== "ALL" && t.collection !== state.selectedCollection) return false;
    if (!q) return true;
    return (
      t.name.toLowerCase().includes(q) ||
      t.collection.toLowerCase().includes(q) ||
      String(t.tokenId).includes(q)
    );
  });
}

function renderGallery() {
  const grid = $("nft-grid");
  grid.innerHTML = "";
  const list = getFilteredTokens();

  if (list.length === 0) {
    const div = document.createElement("div");
    div.className = "empty-state";
    div.textContent = state.tokens.length === 0
      ? "Belum ada NFT di vault. Klik '+ Upload Gambar' untuk menyimpan gambar pertama Anda ke CointMU."
      : "Tidak ada NFT yang cocok dengan filter saat ini.";
    grid.appendChild(div);
    return;
  }

  const queue = [];

  list.forEach((token) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "nft-card";
    card.addEventListener("click", () => openDetailModal(token));

    const thumb = document.createElement("div");
    thumb.className = "nft-thumb";

    const badge = document.createElement("span");
    badge.className = "nft-thumb-badge";
    badge.textContent = `#${token.tokenId}`;
    thumb.appendChild(badge);

    const cached = state.imageCache.get(token.tokenId);
    if (!token.finalized) {
      const sk = document.createElement("div");
      sk.className = "nft-skeleton";
      sk.style.animation = "none";
      sk.textContent = `Upload ${token.uploadedChunks}/${token.expectedChunks} chunk`;
      thumb.appendChild(sk);
    } else if (cached?.blobUrl) {
      const img = document.createElement("img");
      img.src = cached.blobUrl;
      img.alt = token.name;
      img.loading = "lazy";
      thumb.appendChild(img);
    } else if (cached?.error) {
      const sk = document.createElement("div");
      sk.className = "nft-skeleton";
      sk.style.animation = "none";
      sk.textContent = "Gagal memuat byte";
      thumb.appendChild(sk);
    } else {
      const sk = document.createElement("div");
      sk.className = "nft-skeleton";
      sk.textContent = "Membaca chunk...";
      thumb.appendChild(sk);
      queue.push({ token, thumb, badge });
    }

    const body = document.createElement("div");
    body.className = "nft-body";

    const title = document.createElement("div");
    title.className = "nft-title";
    title.textContent = token.name;

    const row1 = document.createElement("div");
    row1.className = "nft-meta-row";
    const colSpan = document.createElement("span");
    colSpan.textContent = token.collection;
    const sizeSpan = document.createElement("span");
    sizeSpan.textContent = formatBytes(token.totalBytes);
    row1.append(colSpan, sizeSpan);

    const row2 = document.createElement("div");
    row2.className = "nft-meta-row";
    const chunkSpan = document.createElement("span");
    chunkSpan.textContent = `${token.uploadedChunks}/${token.expectedChunks} chunk`;
    const statusSpan = document.createElement("span");
    statusSpan.textContent = token.finalized ? "On-Chain ✓" : "Belum Selesai";
    if (!token.finalized) statusSpan.style.color = "var(--amber)";
    row2.append(chunkSpan, statusSpan);

    body.append(title, row1, row2);
    card.append(thumb, body);
    grid.appendChild(card);
  });

  // Load up to 3 images concurrently so gallery feels fast without overloading RPC
  let idx = 0;
  const worker = async () => {
    while (idx < queue.length) {
      const item = queue[idx++];
      const res = await reconstructTokenImage(item.token);
      if (!document.body.contains(item.thumb)) continue;
      item.thumb.innerHTML = "";
      item.thumb.appendChild(item.badge);
      if (res?.blobUrl) {
        const img = document.createElement("img");
        img.src = res.blobUrl;
        img.alt = item.token.name;
        item.thumb.appendChild(img);
      } else {
        const errDiv = document.createElement("div");
        errDiv.className = "nft-skeleton";
        errDiv.style.animation = "none";
        errDiv.textContent = "Gagal membaca chunk";
        item.thumb.appendChild(errDiv);
      }
    }
  };
  for (let w = 0; w < Math.min(3, queue.length); w++) worker();
}

/* =========================================================
   Detail Modal, Provenance, Transfer & Burn
   ========================================================= */
async function openDetailModal(token) {
  state.activeDetailToken = token;
  $("detail-title").textContent = token.name;
  $("detail-subtitle").textContent = `Token #${token.tokenId} · ${new Date(token.createdAt * 1000).toLocaleString("id-ID")}`;
  $("detail-collection").textContent = token.collection;
  $("detail-desc").textContent = token.description || "Tanpa deskripsi.";
  $("detail-owner").textContent = shortAddr(token.currentOwner);
  $("detail-owner").title = token.currentOwner;
  $("detail-creator").textContent = shortAddr(token.creator);
  $("detail-creator").title = token.creator;
  $("detail-mime-dims").textContent = `${token.mimeType}${token.width ? ` · ${token.width}×${token.height}` : ""}`;
  $("detail-size").textContent = `${formatBytes(token.totalBytes)} (${token.totalBytes.toLocaleString("id-ID")} B)`;
  $("detail-chunks-count").textContent = `${token.uploadedChunks} / ${token.expectedChunks} chunk`;
  $("detail-hash").textContent = token.contentHash;

  const stBadge = $("detail-status-badge");
  stBadge.textContent = token.finalized ? "Finalized On-Chain" : "Belum Selesai";
  stBadge.className = token.finalized ? "chip chip-green" : "chip chip-amber";

  const isOwner = Boolean(
    state.walletAddress &&
    token.currentOwner.toLowerCase() === state.walletAddress.toLowerCase()
  );
  $("detail-owner-box").hidden = !isOwner;
  $("btn-resume-from-detail").hidden = !(isOwner && !token.finalized);
  $("btn-download-nft").disabled = true;

  $("detail-img").hidden = true;
  $("detail-img-placeholder").hidden = false;
  $("detail-img-placeholder").textContent = token.finalized
    ? "Merekonstruksi byte dari kontrak SSTORE2..."
    : `Upload belum selesai (${token.uploadedChunks}/${token.expectedChunks} chunk).`;
  $("detail-verify-badge").textContent = token.finalized ? "Memverifikasi..." : "Menunggu Finalisasi";
  $("detail-verify-badge").className = "chip";
  $("detail-ptr-list").innerHTML = "";
  $("detail-ptr-count").textContent = "Memuat...";

  openModal("modal-detail");

  const entry = await reconstructTokenImage(token);
  if (state.activeDetailToken?.tokenId !== token.tokenId) return;

  if (entry?.pointers) {
    $("detail-ptr-count").textContent = `${entry.pointers.length} kontrak`;
    const ptrWrap = $("detail-ptr-list");
    ptrWrap.innerHTML = "";
    entry.pointers.forEach((ptr, i) => {
      const row = document.createElement("div");
      row.className = "ptr-row";
      const lbl = document.createElement("span");
      lbl.className = "muted-sm";
      lbl.textContent = `Chunk #${i}`;
      const code = document.createElement("code");
      code.textContent = ptr;
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-tiny";
      copyBtn.textContent = "Salin";
      copyBtn.addEventListener("click", () => copyText(ptr));
      row.append(lbl, code, copyBtn);
      ptrWrap.appendChild(row);
    });
  }

  if (token.finalized && entry?.blobUrl) {
    $("detail-img").src = entry.blobUrl;
    $("detail-img").hidden = false;
    $("detail-img-placeholder").hidden = true;
    $("btn-download-nft").disabled = false;

    const vb = $("detail-verify-badge");
    if (entry.hashMatch) {
      vb.textContent = "Hash Cocok ✓";
      vb.className = "chip chip-green";
    } else {
      vb.textContent = "Hash Tidak Cocok!";
      vb.className = "chip chip-danger";
    }
  } else if (entry?.error) {
    $("detail-img-placeholder").textContent = `Gagal membaca chunk: ${entry.error}`;
  }
}

function formatTokenUriForDisplay(rawJsonStr) {
  const parsed = JSON.parse(rawJsonStr);
  if (parsed.image && parsed.image.length > 180) {
    parsed.image = `${parsed.image.slice(0, 120)}... [${parsed.image.length} chars]`;
  }
  return JSON.stringify(parsed, null, 2);
}

function buildFallbackMetadata(token) {
  return {
    name: token.name,
    description: token.description,
    attributes: [
      { trait_type: "Collection", value: token.collection },
      { trait_type: "MIME", value: token.mimeType },
      { trait_type: "Bytes", value: token.totalBytes },
      { trait_type: "Chunks", value: token.uploadedChunks },
      { trait_type: "Finalized", value: String(token.finalized) },
      { trait_type: "Storage", value: "SSTORE2-chunked-on-chain" },
      { trait_type: "ContentHash", value: token.contentHash }
    ],
    storage: "SSTORE2-chunked-on-chain",
    chunkCount: token.uploadedChunks,
    totalBytes: token.totalBytes,
    contentHash: token.contentHash,
    _reconstructedBy: "dweb-nft client fallback (legacy v1.0 tokenURI() exceeded node gas cap)"
  };
}

async function openTokenUriModal() {
  const token = state.activeDetailToken;
  if (!token) return;
  $("tokenuri-note").textContent = "Dibaca langsung dari smart contract CointMU.";
  $("tokenuri-json").textContent = "Membaca tokenURI() dari smart contract...";
  $("tokenuri-raw").value = "";
  openModal("modal-tokenuri");
  try {
    const uri = await state.readContract.tokenURI(token.tokenId);
    $("tokenuri-raw").value = uri;
    if (uri.startsWith("data:application/json;utf8,")) {
      const jsonStr = uri.slice("data:application/json;utf8,".length);
      $("tokenuri-note").textContent = "Dibaca langsung dari smart contract CointMU (UTF-8 JSON data URI).";
      $("tokenuri-json").textContent = formatTokenUriForDisplay(jsonStr);
    } else if (uri.startsWith("data:application/json;base64,")) {
      const b64 = uri.slice("data:application/json;base64,".length);
      const binStr = atob(b64);
      const bytes = Uint8Array.from(binStr, (c) => c.charCodeAt(0));
      const jsonStr = new TextDecoder().decode(bytes);
      $("tokenuri-note").textContent = "Dibaca langsung dari smart contract CointMU (Base64 encoded JSON).";
      $("tokenuri-json").textContent = formatTokenUriForDisplay(jsonStr);
    } else {
      $("tokenuri-json").textContent = uri;
    }
  } catch (err) {
    const fallback = buildFallbackMetadata(token);
    const fallbackJson = JSON.stringify(fallback, null, 2);
    $("tokenuri-note").textContent =
      `Panggilan tokenURI() kontrak gagal (${parseError(err)}). Pada kontrak v1.0 untuk gambar besar, encoding Base64 ganda dapat melampaui batas rpc.gascap node; di bawah ini adalah metadata hasil rekonstruksi client dari getTokenMeta().`;
    $("tokenuri-json").textContent = fallbackJson;
    $("tokenuri-raw").value = `data:application/json;utf8,${JSON.stringify(fallback)}`;
  }
}

/* =========================================================
   Upload & Mint Studio (Lossless / Optional WebP + Resume)
   ========================================================= */
function startResumeMode(token) {
  state.resumeToken = token;
  $("mint-resume-callout").hidden = false;
  $("btn-cancel-resume").hidden = false;
  $("resume-token-id").textContent = String(token.tokenId);
  $("resume-expected-hash").textContent = token.contentHash;
  $("resume-next-chunk").textContent = String(token.uploadedChunks);
  $("resume-total-chunks").textContent = String(token.expectedChunks);

  $("mint-name").value = token.name;
  $("mint-collection").value = token.collection;
  $("mint-desc").value = token.description;
  $("mint-name").disabled = true;
  $("mint-collection").disabled = true;
  $("mint-desc").disabled = true;
  $("toggle-compress-webp").checked = false;
  $("toggle-compress-webp").disabled = true;
  $("webp-controls").hidden = true;

  closeAllModals();
  switchView("mint");
  updateFileCostSpecs();
}

function exitResumeMode() {
  state.resumeToken = null;
  $("mint-resume-callout").hidden = true;
  $("btn-cancel-resume").hidden = true;
  $("mint-name").disabled = false;
  $("mint-collection").disabled = false;
  $("mint-desc").disabled = false;
  $("toggle-compress-webp").disabled = false;
  updateFileCostSpecs();
}

async function readImageDimensions(fileOrBlob, fallbackMime) {
  const url = URL.createObjectURL(fileOrBlob);
  try {
    return await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth || 0, height: img.naturalHeight || 0 });
      img.onerror = () => resolve({ width: 0, height: 0 });
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function compressToWebp(file, quality) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", quality));
    if (!blob) throw new Error("Gagal mengonversi ke WebP.");
    const buf = new Uint8Array(await blob.arrayBuffer());
    return { bytes: buf, mimeType: "image/webp", width: canvas.width, height: canvas.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function prepareSelectedFile() {
  if (!state.rawFile || !state.rawFileBytes) return;

  const compress = !state.resumeToken && $("toggle-compress-webp").checked;
  $("webp-controls").hidden = !compress;
  $("lossless-badge").textContent = compress ? "WebP Terkompresi" : "100% Lossless";
  $("lossless-badge").className = compress ? "chip chip-amber" : "chip chip-white";

  let bytes = state.rawFileBytes;
  let mimeType = state.rawFile.type || "image/png";
  let width = state.rawFileDims.width;
  let height = state.rawFileDims.height;

  if (compress) {
    try {
      const q = Number($("webp-quality").value) / 100;
      const converted = await compressToWebp(state.rawFile, q);
      bytes = converted.bytes;
      mimeType = converted.mimeType;
      width = converted.width;
      height = converted.height;
    } catch (err) {
      showToast("Kompresi gagal", "Menggunakan file asli tanpa kompresi.", "warn");
    }
  }

  const maxChunks = Number(state.config?.maxChunksPerToken || 512);
  const expectedChunks = Math.max(1, Math.ceil(bytes.length / state.chunkSize));
  const contentHash = ethers.keccak256(bytes);

  state.prepared = {
    bytes,
    mimeType,
    width,
    height,
    contentHash,
    expectedChunks,
    filename: state.rawFile.name
  };

  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewUrl = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  $("preview-img").src = state.previewUrl;
  $("preview-filename").textContent = state.rawFile.name;
  $("dropzone-empty").hidden = true;
  $("dropzone-preview").hidden = false;

  if (!state.resumeToken && !$("mint-name").value.trim()) {
    const baseName = state.rawFile.name.replace(/\.[^.]+$/, "");
    $("mint-name").value = baseName.slice(0, 160);
  }

  if (expectedChunks > maxChunks) {
    showToast("File Terlalu Besar", `Maksimal ${maxChunks} chunk (${formatBytes(maxChunks * state.chunkSize)}). Aktifkan kompresi WebP.`, "error", 6500);
  }

  updateFileCostSpecs();
}

function updateFileCostSpecs() {
  const prep = state.prepared;
  if (!prep) {
    $("file-specs").hidden = true;
    $("inline-uri-note").hidden = true;
    $("ext-chunk-warning").hidden = true;
    $("btn-start-mint").disabled = true;
    $("btn-start-mint").textContent = "Pilih Gambar Terlebih Dahulu";
    return;
  }

  $("file-specs").hidden = false;
  $("spec-mime").textContent = prep.mimeType;
  $("spec-dims").textContent = prep.width ? `${prep.width} × ${prep.height} px` : "—";
  $("spec-bytes").textContent = `${formatBytes(prep.bytes.length)} (${prep.bytes.length.toLocaleString("id-ID")} B)`;
  $("spec-chunks").textContent = `${prep.expectedChunks} chunk`;
  $("spec-hash").textContent = prep.contentHash;

  const remainingChunks = state.resumeToken
    ? Math.max(0, state.resumeToken.expectedChunks - state.resumeToken.uploadedChunks)
    : prep.expectedChunks;

  // Estimate: ~320k overhead + ~222 gas per byte for SSTORE2 deployment + ~32k tx base per chunk
  const estGas = BigInt(remainingChunks * 35000) + BigInt(prep.bytes.length * 222) + (state.resumeToken ? 0n : 300000n);
  const estWei = estGas * state.gasPriceWei;
  $("spec-gas").textContent = `~${Number(estGas).toLocaleString("id-ID")} gas`;
  $("spec-cost").textContent = `~${Number(ethers.formatEther(estWei)).toFixed(6)} CMU`;

  const inlineCap = Number(state.config?.maxTokenUriInlineBytes || 65536);
  const capLabel = formatBytes(inlineCap).replace(/\.0\s/, " ");
  $("inline-cap-label").textContent = capLabel;
  $("inline-cap-label-2").textContent = capLabel;
  $("inline-uri-note").hidden = prep.bytes.length <= inlineCap;

  const showExtWarn = Boolean(state.injectedProvider) && remainingChunks > 10;
  $("ext-chunk-warning").hidden = !showExtWarn;
  if (showExtWarn) $("ext-chunk-count").textContent = String(remainingChunks);

  const maxChunks = Number(state.config?.maxChunksPerToken || 512);
  const btn = $("btn-start-mint");

  if (state.isMinting) {
    btn.disabled = true;
    return;
  }

  if (prep.expectedChunks > maxChunks) {
    btn.disabled = true;
    btn.textContent = "File Melebihi Batas 8 MB";
    return;
  }

  if (state.resumeToken) {
    const hashOk = prep.contentHash.toLowerCase() === state.resumeToken.contentHash.toLowerCase();
    if (!hashOk) {
      btn.disabled = true;
      btn.textContent = "Hash File Berbeda! Pilih File Asli yang Sama";
    } else {
      btn.disabled = false;
      btn.textContent = `Lanjutkan Upload (${remainingChunks} Chunk Tersisa)`;
    }
  } else {
    btn.disabled = false;
    btn.textContent = `Mint & Simpan On-Chain (${prep.expectedChunks} Chunk)`;
  }
}

async function handleFilePicked(file) {
  if (!file) return;
  if (!ALLOWED_UPLOAD_MIMES.has(file.type)) {
    showToast(
      "Format Tidak Didukung",
      "Hanya gambar raster aman yang diizinkan (PNG, JPG, WebP, GIF, AVIF). SVG diblokir demi mencegah Stored XSS.",
      "warn",
      6000
    );
    return;
  }
  state.rawFile = file;
  state.rawFileBytes = new Uint8Array(await file.arrayBuffer());
  state.rawFileDims = await readImageDimensions(file, file.type);
  await prepareSelectedFile();
}

function appendChunkLog(chunkIdx, total, txHash, pointer, statusText) {
  const wrap = $("chunk-log");
  const existing = document.getElementById(`clog-${chunkIdx}`);
  const row = existing || document.createElement("div");
  row.id = `clog-${chunkIdx}`;
  row.className = "chunk-log-row";
  row.innerHTML = "";

  const left = document.createElement("span");
  left.textContent = `Chunk ${chunkIdx + 1}/${total} · ${statusText}`;

  const right = document.createElement("code");
  if (pointer) {
    right.textContent = `SSTORE2 ${shortAddr(pointer)}`;
    right.title = pointer;
  } else if (txHash) {
    right.textContent = `tx ${shortAddr(txHash)}`;
    right.title = txHash;
  }
  row.append(left, right);
  if (!existing) wrap.prepend(row);
}

async function executeMintOrResume(e) {
  e.preventDefault();
  if (!state.prepared || state.isMinting) return;

  if (!state.walletAddress || !state.signer) {
    openWalletModal();
    showToast("Wallet Diperlukan", "Hubungkan Wallet Lokal atau Ekstensi terlebih dahulu.", "warn");
    return;
  }
  const expectedChain = state.config.chainId || 1912;
  if (state.walletChainId !== expectedChain) {
    showToast("Jaringan Salah", `Pindahkan wallet ke CointMU Mainnet (Chain ID ${expectedChain}).`, "error");
    return;
  }

  const prep = state.prepared;
  const vaultWrite = new ethers.Contract(state.config.contractAddress, ABI, state.signer);
  const iface = new ethers.Interface(ABI);

  state.isMinting = true;
  $("btn-start-mint").disabled = true;
  $("btn-start-mint").textContent = "Sedang Menyimpan ke Blockchain...";
  $("mint-progress-panel").hidden = false;
  $("progress-done-actions").hidden = true;
  $("chunk-log").innerHTML = "";

  const totalChunks = state.resumeToken ? state.resumeToken.expectedChunks : prep.expectedChunks;
  let tokenId = state.resumeToken ? state.resumeToken.tokenId : null;
  let startIdx = state.resumeToken ? state.resumeToken.uploadedChunks : 0;

  try {
    for (let i = startIdx; i < totalChunks; i++) {
      const startByte = i * state.chunkSize;
      const endByte = Math.min(prep.bytes.length, startByte + state.chunkSize);
      const chunkBytes = prep.bytes.slice(startByte, endByte);

      $("progress-title").textContent = i === 0 && !state.resumeToken
        ? "Minting NFT & Menyimpan Chunk #1..."
        : `Menyimpan Chunk #${i + 1} dari ${totalChunks}...`;
      $("progress-counter").textContent = `${i} / ${totalChunks}`;
      $("progress-fill").style.width = `${Math.round((i / totalChunks) * 100)}%`;

      let tx;
      const safeGasLimit = BigInt(chunkBytes.length) * 260n + 650000n;
      if (i === 0 && tokenId === null) {
        tx = await vaultWrite.mintWithFirstChunk(
          {
            name: $("mint-name").value.trim(),
            description: $("mint-desc").value.trim(),
            collection: $("mint-collection").value.trim() || "Personal",
            mimeType: prep.mimeType,
            width: prep.width,
            height: prep.height,
            totalBytes: prep.bytes.length,
            expectedChunks: totalChunks,
            contentHash: prep.contentHash
          },
          chunkBytes,
          { gasLimit: safeGasLimit }
        );
      } else {
        tx = await vaultWrite.appendChunk(tokenId, i, chunkBytes, { gasLimit: safeGasLimit });
      }

      appendChunkLog(i, totalChunks, tx.hash, null, "Mining blok PoW...");
      const receipt = await tx.wait();

      let ptr = null;
      for (const log of receipt.logs) {
        try {
          const parsed = iface.parseLog(log);
          if (parsed?.name === "TokenMinted" && tokenId === null) {
            tokenId = Number(parsed.args.tokenId);
          }
          if (parsed?.name === "ChunkStored") {
            ptr = parsed.args.pointer;
          }
        } catch {
          // ignore
        }
      }

      appendChunkLog(i, totalChunks, tx.hash, ptr, `Blok #${receipt.blockNumber} ✓`);
      $("progress-counter").textContent = `${i + 1} / ${totalChunks}`;
      $("progress-fill").style.width = `${Math.round(((i + 1) / totalChunks) * 100)}%`;
    }

    state.lastMintedTokenId = tokenId;
    $("progress-title").textContent = `Selesai! NFT #${tokenId} tersimpan 100% on-chain.`;
    $("progress-status").textContent = `Seluruh ${totalChunks} chunk SSTORE2 telah terkonfirmasi di CointMU Chain ID ${expectedChain}.`;
    $("progress-done-actions").hidden = false;
    exitResumeMode();
    showToast("Berhasil Mint On-Chain!", `Token #${tokenId} (${formatBytes(prep.bytes.length)}) tersimpan permanen.`, "success", 6500);
    await syncFromChain();
  } catch (err) {
    console.error(err);
    const msg = parseError(err);
    $("progress-title").textContent = "Terhenti — Progres Chunk Aman di Blockchain";
    $("progress-status").textContent = tokenId !== null
      ? `Error: ${msg}. Anda dapat melanjutkan Token #${tokenId} dari tab Galeri tanpa mengulang chunk yang sudah masuk!`
      : `Error: ${msg}`;
    showToast("Upload Terhenti", msg, "error", 8000);
    await syncFromChain();
  } finally {
    state.isMinting = false;
    updateFileCostSpecs();
  }
}

/* =========================================================
   Wallet System (Local Non-Custodial Wallet + Browser Extension)
   ========================================================= */
window.addEventListener("eip6963:announceProvider", (ev) => {
  if (ev?.detail?.provider) state.eip6963Providers.push(ev.detail);
});
window.dispatchEvent(new Event("eip6963:requestProvider"));

function pickWalletProvider() {
  if (window.ethereum?.isCointMU) return { provider: window.ethereum, name: "CointMU Wallet" };
  const cmu = state.eip6963Providers.find(
    (p) => p.provider?.isCointMU || /cointmu/i.test(p.info?.name || "")
  );
  if (cmu) return { provider: cmu.provider, name: cmu.info?.name || "CointMU Wallet" };
  if (window.ethereum) {
    return { provider: window.ethereum, name: window.ethereum.isMetaMask ? "MetaMask" : "Web3 Wallet" };
  }
  if (state.eip6963Providers.length > 0) {
    return { provider: state.eip6963Providers[0].provider, name: state.eip6963Providers[0].info?.name || "Web3 Wallet" };
  }
  return null;
}

function getSavedLocalWallet() {
  try {
    const raw = localStorage.getItem(LOCAL_WALLET_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function switchWalletTab(tab) {
  document.querySelectorAll("#wallet-mode-tabs .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.wtab === tab);
  });
  $("wtab-local").hidden = tab !== "local";
  $("wtab-ext").hidden = tab !== "ext";
}

function isInsecureRemoteHttp() {
  const host = window.location.hostname;
  return (
    window.location.protocol === "http:" &&
    host !== "localhost" &&
    host !== "127.0.0.1" &&
    host !== "::1" &&
    host !== "[::1]"
  );
}

function openWalletModal(preferredTab = null) {
  const picked = pickWalletProvider();
  const saved = getSavedLocalWallet();
  $("ext-detect-status").textContent = picked
    ? `Terdeteksi ekstensi: ${picked.name}. Klik tombol di bawah untuk menghubungkan.`
    : "Belum ada ekstensi CointMU Wallet / MetaMask terdeteksi. Gunakan tab Wallet Lokal (tanpa ekstensi).";

  $("http-tls-warning").hidden = !isInsecureRemoteHttp();

  if (saved?.address && saved?.keystoreJson) {
    $("legacy-wallet-notice").hidden = true;
    $("form-local-unlock").hidden = false;
    $("form-local-import").hidden = true;
    $("saved-local-addr").textContent = saved.address;
    $("local-unlock-pass").value = "";
  } else {
    $("legacy-wallet-notice").hidden = !(saved?.encryptedSecret && !saved?.keystoreJson);
    $("form-local-unlock").hidden = true;
    $("form-local-import").hidden = false;
    $("local-secret-input").value = "";
    $("local-set-pass").value = "";
    $("local-remember-check").checked = false;
    $("local-pass-wrap").hidden = true;
  }

  switchWalletTab(preferredTab || (picked && !saved?.keystoreJson ? "ext" : "local"));
  openModal("modal-wallet");
}

function buildWalletFromSecret(secretInput) {
  const clean = secretInput.trim().replace(/\s+/g, " ");
  if (!clean) throw new Error("Private key atau 12 kata tidak boleh kosong.");
  if (clean.split(" ").length >= 12) {
    const hd = ethers.Wallet.fromPhrase(clean);
    return new ethers.Wallet(hd.privateKey, state.readProvider);
  }
  const hex = clean.startsWith("0x") ? clean : `0x${clean}`;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("Format tidak valid. Masukkan Private Key 64-hex (0x...) atau 12 kata mnemonic.");
  }
  return new ethers.Wallet(hex, state.readProvider);
}

async function activateLocalWallet(wallet) {
  state.injectedProvider = null;
  state.browserProvider = null;
  state.signer = wallet;
  state.walletProviderName = "Wallet Lokal";
  state.walletAddress = ethers.getAddress(wallet.address);
  state.walletChainId = state.config?.chainId || 1912;

  hideNotice();
  closeAllModals();
  await updateWalletUI();
  renderResumeBanner();
  renderGallery();
  showToast("Wallet Lokal Aktif", `${shortAddr(state.walletAddress)} siap upload & mint di Chain 1912.`, "success");
}

async function connectExtensionWallet() {
  const picked = pickWalletProvider();
  if (!picked) {
    showToast("Ekstensi Tidak Ditemukan", "Gunakan tab Wallet Lokal agar langsung bisa mint.", "warn");
    switchWalletTab("local");
    return;
  }
  try {
    state.injectedProvider = picked.provider;
    state.walletProviderName = picked.name;
    const accounts = await picked.provider.request({ method: "eth_requestAccounts" });
    if (!accounts?.length) throw new Error("Tidak ada akun dipilih.");
    state.walletAddress = ethers.getAddress(accounts[0]);
    const chainHex = await picked.provider.request({ method: "eth_chainId" });
    state.walletChainId = parseInt(chainHex, 16);
    state.browserProvider = new ethers.BrowserProvider(picked.provider);
    state.signer = await state.browserProvider.getSigner();

    if (typeof picked.provider.on === "function") {
      picked.provider.on("accountsChanged", async (accs) => {
        if (!accs?.length) return disconnectWallet();
        state.walletAddress = ethers.getAddress(accs[0]);
        state.browserProvider = new ethers.BrowserProvider(state.injectedProvider);
        state.signer = await state.browserProvider.getSigner();
        updateWalletUI();
        renderResumeBanner();
        renderGallery();
      });
      picked.provider.on("chainChanged", async (hex) => {
        state.walletChainId = parseInt(hex, 16);
        state.browserProvider = new ethers.BrowserProvider(state.injectedProvider);
        state.signer = await state.browserProvider.getSigner();
        updateWalletUI();
      });
    }
    hideNotice();
    closeAllModals();
    await updateWalletUI();
    renderResumeBanner();
    renderGallery();
    showToast("Wallet Terhubung", `${state.walletProviderName} (${shortAddr(state.walletAddress)})`, "success");
  } catch (err) {
    showToast("Gagal Hubungkan Wallet", parseError(err), "error");
  }
}

function disconnectWallet() {
  state.injectedProvider = null;
  state.walletProviderName = null;
  state.walletAddress = null;
  state.walletChainId = null;
  state.browserProvider = null;
  state.signer = null;
  updateWalletUI();
  renderResumeBanner();
  renderGallery();
}

async function updateWalletUI() {
  const connected = Boolean(state.walletAddress);
  const expected = state.config?.chainId || 1912;

  $("btn-wallet").textContent = connected ? shortAddr(state.walletAddress) : "Hubungkan Wallet";
  $("wallet-strip").hidden = !connected;
  if (!connected) return;

  $("wallet-provider-name").textContent = state.walletProviderName || "Wallet";
  $("wallet-address").textContent = shortAddr(state.walletAddress);
  $("wallet-address").title = state.walletAddress;

  const chip = $("wallet-chain-chip");
  if (state.walletChainId === expected) {
    chip.textContent = `Chain ${state.walletChainId}`;
    chip.className = "chip chip-green";
    $("btn-switch-network").hidden = true;
  } else {
    chip.textContent = `Chain ${state.walletChainId ?? "?"} ≠ ${expected}`;
    chip.className = "chip chip-danger";
    $("btn-switch-network").hidden = false;
  }

  try {
    const bal = await state.readProvider.getBalance(state.walletAddress);
    $("wallet-balance").textContent = `${Number(ethers.formatEther(bal)).toFixed(4)} ${state.config.symbol || "CMU"}`;
  } catch {
    $("wallet-balance").textContent = "— CMU";
  }
}

async function switchToCointMU() {
  if (!state.injectedProvider) return;
  const chainHex = "0x" + Number(state.config.chainId || 1912).toString(16);
  try {
    await state.injectedProvider.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: chainHex }]
    });
  } catch (err) {
    if (err?.code === 4902 || String(err?.message || "").includes("Unrecognized")) {
      try {
        await state.injectedProvider.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: chainHex,
            chainName: "CointMU Mainnet",
            nativeCurrency: { name: "CointMU", symbol: "CMU", decimals: 18 },
            rpcUrls: [state.config.directRpcUrl || new URL("/rpc", window.location.origin).href]
          }]
        });
      } catch (e2) {
        showToast("Tambahkan Jaringan Manual", parseError(e2), "warn");
      }
    } else {
      showToast("Pindah Jaringan Manual", parseError(err), "warn");
    }
  }
}

/* =========================================================
   Event Binding
   ========================================================= */
function bindEvents() {
  document.querySelectorAll(".tab-btn").forEach((b) =>
    b.addEventListener("click", () => switchView(b.dataset.view))
  );
  $("btn-goto-mint").addEventListener("click", () => switchView("mint"));
  $("btn-refresh").addEventListener("click", async () => {
    await syncFromChain();
    showToast("Tersinkron", "Galeri terbaru dimuat dari CointMU.", "info", 2200);
  });
  $("btn-close-notice").addEventListener("click", hideNotice);
  $("btn-copy-contract").addEventListener("click", () => copyText(state.config?.contractAddress || ""));

  // Wallet
  $("btn-wallet").addEventListener("click", () => {
    if (state.walletAddress) copyText(state.walletAddress);
    else openWalletModal();
  });
  $("btn-disconnect").addEventListener("click", disconnectWallet);
  $("btn-switch-network").addEventListener("click", switchToCointMU);
  $("btn-rpc-guide").addEventListener("click", () => openWalletModal("ext"));
  $("btn-connect-ext").addEventListener("click", connectExtensionWallet);
  document.querySelectorAll("#wallet-mode-tabs .seg-btn").forEach((b) =>
    b.addEventListener("click", () => switchWalletTab(b.dataset.wtab))
  );
  $("local-remember-check").addEventListener("change", (e) => {
    $("local-pass-wrap").hidden = !e.target.checked;
  });
  $("form-local-import").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("btn-local-import-submit");
    const origText = btn.textContent;
    try {
      const wallet = buildWalletFromSecret($("local-secret-input").value);
      if ($("local-remember-check").checked) {
        const pass = $("local-set-pass").value;
        if (pass.length < 8) {
          showToast("Password terlalu pendek", "Minimal 8 karakter untuk Web3 Keystore v3.", "warn");
          return;
        }
        btn.disabled = true;
        btn.textContent = "Mengenkripsi Keystore...";
        const keystoreJson = await wallet.encrypt(pass);
        localStorage.setItem(
          LOCAL_WALLET_STORAGE_KEY,
          JSON.stringify({ address: ethers.getAddress(wallet.address), version: 2, keystoreJson })
        );
      }
      $("local-secret-input").value = "";
      $("local-set-pass").value = "";
      await activateLocalWallet(wallet);
    } catch (err) {
      showToast("Gagal Impor Wallet", parseError(err), "error");
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  });
  $("form-local-unlock").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("btn-local-unlock-submit");
    const origText = btn.textContent;
    try {
      const saved = getSavedLocalWallet();
      if (!saved?.keystoreJson) {
        showToast("Format Lama", "Impor ulang wallet Anda untuk migrasi ke Web3 Keystore v3.", "warn");
        openWalletModal("local");
        return;
      }
      btn.disabled = true;
      btn.textContent = "Membuka Keystore...";
      const unlocked = await ethers.Wallet.fromEncryptedJson(saved.keystoreJson, $("local-unlock-pass").value);
      $("local-unlock-pass").value = "";
      await activateLocalWallet(unlocked.connect(state.readProvider));
    } catch (err) {
      showToast("Password Salah / Keystore Gagal", "Password tidak cocok untuk wallet tersimpan.", "error");
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  });
  $("btn-forget-local").addEventListener("click", () => {
    if (!window.confirm("Hapus wallet terenkripsi di browser ini?")) return;
    localStorage.removeItem(LOCAL_WALLET_STORAGE_KEY);
    disconnectWallet();
    openWalletModal("local");
  });

  // Gallery filters
  document.querySelectorAll("#gallery-filter-tabs .seg-btn").forEach((b) =>
    b.addEventListener("click", () => {
      state.filterMode = b.dataset.filter;
      document.querySelectorAll("#gallery-filter-tabs .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
      renderGallery();
    })
  );
  $("gallery-search").addEventListener("input", renderGallery);

  // Dropzone & File handling
  const dz = $("dropzone");
  const fi = $("file-input");
  dz.addEventListener("click", (e) => {
    if (e.target.id === "btn-change-file") return;
    fi.click();
  });
  dz.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      fi.click();
    }
  });
  $("btn-change-file").addEventListener("click", (e) => {
    e.stopPropagation();
    fi.click();
  });
  fi.addEventListener("change", (e) => handleFilePicked(e.target.files?.[0]));
  dz.addEventListener("dragover", (e) => {
    e.preventDefault();
    dz.classList.add("dragover");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    handleFilePicked(e.dataTransfer?.files?.[0]);
  });

  $("toggle-compress-webp").addEventListener("change", prepareSelectedFile);
  $("webp-quality").addEventListener("input", (e) => {
    $("webp-quality-label").textContent = `${e.target.value}%`;
  });
  $("webp-quality").addEventListener("change", prepareSelectedFile);
  $("btn-cancel-resume").addEventListener("click", exitResumeMode);
  $("form-mint").addEventListener("submit", executeMintOrResume);
  $("btn-view-minted").addEventListener("click", () => {
    switchView("gallery");
    const t = state.tokens.find((x) => x.tokenId === state.lastMintedTokenId);
    if (t) openDetailModal(t);
  });

  // Detail modal actions
  $("btn-download-nft").addEventListener("click", () => {
    const token = state.activeDetailToken;
    const entry = token ? state.imageCache.get(token.tokenId) : null;
    if (!entry?.blobUrl) return;
    const ext = MIME_TO_EXT[token.mimeType] || "bin";
    const a = document.createElement("a");
    a.href = entry.blobUrl;
    a.download = `${safeSlug(token.name)}-${token.tokenId}.${ext}`;
    a.click();
  });
  $("btn-view-tokenuri").addEventListener("click", openTokenUriModal);
  $("btn-copy-tokenuri").addEventListener("click", () => copyText($("tokenuri-raw").value));
  $("btn-resume-from-detail").addEventListener("click", () => {
    if (state.activeDetailToken) startResumeMode(state.activeDetailToken);
  });

  $("form-transfer").addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = state.activeDetailToken;
    const to = $("transfer-to").value.trim();
    if (!token || !state.signer) return;
    if (!ethers.isAddress(to)) {
      showToast("Alamat Tidak Valid", "Masukkan alamat wallet 0x yang valid.", "warn");
      return;
    }
    const btn = $("btn-transfer-nft");
    btn.disabled = true;
    btn.textContent = "Mengirim...";
    try {
      const vault = new ethers.Contract(state.config.contractAddress, ABI, state.signer);
      const tx = await vault["safeTransferFrom(address,address,uint256)"](state.walletAddress, to, token.tokenId);
      await tx.wait();
      showToast("NFT Ditransfer", `Token #${token.tokenId} dikirim ke ${shortAddr(to)}.`, "success");
      $("transfer-to").value = "";
      closeAllModals();
      await syncFromChain();
    } catch (err) {
      showToast("Transfer Gagal", parseError(err), "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Transfer";
    }
  });

  $("btn-burn-nft").addEventListener("click", async () => {
    const token = state.activeDetailToken;
    if (!token || !state.signer) return;
    if (!window.confirm(`Burn NFT "${token.name}" (#${token.tokenId})? Token tidak akan tampil di galeri lagi.`)) return;
    const btn = $("btn-burn-nft");
    btn.disabled = true;
    try {
      const vault = new ethers.Contract(state.config.contractAddress, ABI, state.signer);
      const tx = await vault.burn(token.tokenId);
      await tx.wait();
      showToast("NFT Di-burn", `Token #${token.tokenId} telah di-burn.`, "info");
      closeAllModals();
      await syncFromChain();
    } catch (err) {
      showToast("Burn Gagal", parseError(err), "error");
    } finally {
      btn.disabled = false;
    }
  });

  // Modals close
  document.querySelectorAll(".modal-close").forEach((b) => b.addEventListener("click", closeAllModals));
  document.querySelectorAll(".modal-backdrop").forEach((m) =>
    m.addEventListener("click", (e) => {
      if (e.target === m) closeAllModals();
    })
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAllModals();
  });
}

async function init() {
  bindEvents();
  try {
    await loadConfig();
    await syncFromChain();
  } catch (err) {
    console.error(err);
    showNotice(parseError(err));
  }
}

init();
