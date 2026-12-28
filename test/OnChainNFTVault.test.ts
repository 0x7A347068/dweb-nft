import { expect } from "chai";
import { ethers } from "ethers";
import fs from "fs";
import path from "path";

describe("OnChainNFTVault (SSTORE2 Chunked ERC-721)", function () {
  let provider: ethers.JsonRpcProvider;
  let owner: ethers.Signer;
  let user2: ethers.Signer;
  let vault: ethers.Contract;
  let abi: ethers.InterfaceAbi;
  let bytecode: string;

  before(async function () {
    const rpcUrl = process.env.CMU_RPC_URL || "http://127.0.0.1:8555";
    provider = new ethers.JsonRpcProvider(rpcUrl);

    const artifactPath = path.resolve(process.cwd(), "artifacts", "OnChainNFTVault.json");
    const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
    abi = artifact.abi;
    const rawBytecode = artifact.bytecode ?? artifact.evm?.bytecode?.object;
    const bytecodeStr = typeof rawBytecode === "string" ? rawBytecode : rawBytecode?.object;
    bytecode = bytecodeStr.startsWith("0x") ? bytecodeStr : `0x${bytecodeStr}`;

    const accounts = (await provider.send("eth_accounts", [])) as string[];
    expect(accounts.length).to.be.greaterThan(1);
    owner = await provider.getSigner(accounts[0]);
    user2 = await provider.getSigner(accounts[1]);
  });

  beforeEach(async function () {
    const factory = new ethers.ContractFactory(abi, bytecode, owner);
    const deployed = await factory.deploy();
    await deployed.waitForDeployment();
    vault = new ethers.Contract(await deployed.getAddress(), abi, owner);
  });

  it("should expose ERC-165, ERC-721, and ERC-721Metadata interfaces", async function () {
    expect(await vault.name()).to.equal("CointMU On-Chain Vault");
    expect(await vault.symbol()).to.equal("CMUV");
    expect(await vault.supportsInterface("0x01ffc9a7")).to.equal(true);
    expect(await vault.supportsInterface("0x80ac58cd")).to.equal(true);
    expect(await vault.supportsInterface("0x5b5e139f")).to.equal(true);
    expect(await vault.supportsInterface("0xffffffff")).to.equal(false);
  });

  it("should mint single-chunk PNG NFT, reject SVG MIME type, and return valid utf8 inline tokenURI", async function () {
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const bytes = Buffer.from(pngBase64, "base64");
    const hash = ethers.keccak256(bytes);

    const svgBytes = Buffer.from("<svg></svg>", "utf8");
    let svgRejected = false;
    let svgErrText = "";
    try {
      await vault.mintWithFirstChunk.staticCall(
        {
          name: "Blocked SVG",
          description: "XSS prevention test",
          collection: "Security",
          mimeType: "image/svg+xml",
          width: 64,
          height: 64,
          totalBytes: svgBytes.length,
          expectedChunks: 1,
          contentHash: ethers.keccak256(svgBytes)
        },
        svgBytes
      );
    } catch (err: any) {
      svgErrText = [
        err?.reason,
        err?.revert?.args?.[0],
        err?.shortMessage,
        err?.info?.error?.message,
        err?.message
      ]
        .filter(Boolean)
        .join(" | ");
      svgRejected = svgErrText.includes("Unsupported MIME type") || err?.code === "CALL_EXCEPTION";
    }
    expect(svgRejected, `Expected SVG revert, got: ${svgErrText}`).to.equal(true);
    if (svgErrText.includes("Unsupported MIME type") === false) {
      console.log(`    [info] SVG rejected with: ${svgErrText}`);
    }

    await (
      await vault.mintWithFirstChunk(
        {
          name: 'Pixel "Test" #1',
          description: "Line1\nLine2\\end",
          collection: "Genesis",
          mimeType: "image/png",
          width: 1,
          height: 1,
          totalBytes: bytes.length,
          expectedChunks: 1,
          contentHash: hash
        },
        bytes
      )
    ).wait();

    expect(Number(await vault.totalMinted())).to.equal(1);
    expect(Number(await vault.activeTokenCount())).to.equal(1);

    const meta = await vault.getTokenMeta(1);
    expect(meta.finalized).to.equal(true);
    expect(meta.contentHash).to.equal(hash);

    const onChainHex = await vault.getImageBytes(1);
    expect(ethers.keccak256(onChainHex)).to.equal(hash);

    const ptrs = Array.from(await vault.getChunkPointers(1)) as string[];
    expect(ptrs.length).to.equal(1);
    const rawCode = await provider.getCode(ptrs[0]);
    const rawBytes = ethers.getBytes(rawCode).slice(1);
    expect(ethers.keccak256(rawBytes)).to.equal(hash);

    const uri: string = await vault.tokenURI(1);
    expect(uri.startsWith("data:application/json;utf8,")).to.equal(true);
    const parsed = JSON.parse(uri.slice("data:application/json;utf8,".length));
    expect(parsed.name).to.equal('Pixel "Test" #1');
    expect(parsed.description).to.equal("Line1\nLine2\\end");
    expect(parsed.image.startsWith("data:image/png;base64,")).to.equal(true);
    const decodedPng = Buffer.from(parsed.image.replace("data:image/png;base64,", ""), "base64");
    expect(decodedPng.equals(bytes)).to.equal(true);
  });

  it("should inline 60 KB PNG within gas budget and emit SVG placeholder above 64 KB", async function () {
    const chunkSize = 16384;
    const len60 = 60 * 1024;
    const payload60 = ethers.randomBytes(len60);
    const hash60 = ethers.keccak256(payload60);

    await (
      await vault.mintWithFirstChunk(
        {
          name: "Boundary 60KB",
          description: "Gas benchmark near 64KB cap",
          collection: "Bench",
          mimeType: "image/png",
          width: 512,
          height: 512,
          totalBytes: len60,
          expectedChunks: 4,
          contentHash: hash60
        },
        payload60.slice(0, chunkSize)
      )
    ).wait();
    for (let i = 1; i < 4; i++) {
      const part = payload60.slice(i * chunkSize, Math.min(len60, (i + 1) * chunkSize));
      await (await vault.appendChunk(1, i, part, { gasLimit: 5000000 })).wait();
    }

    const gas60 = await vault.tokenURI.estimateGas(1);
    console.log(`    [bench] tokenURI(60KB PNG) gas = ${gas60.toString()}`);
    expect(Number(gas60)).to.be.lessThan(30000000);

    const uri60: string = await vault.tokenURI(1);
    expect(uri60.startsWith("data:application/json;utf8,")).to.equal(true);
    const parsed60 = JSON.parse(uri60.slice("data:application/json;utf8,".length));
    expect(parsed60.image.startsWith("data:image/png;base64,")).to.equal(true);
    const decoded60 = Buffer.from(parsed60.image.replace("data:image/png;base64,", ""), "base64");
    expect(decoded60.length).to.equal(len60);
    expect(ethers.keccak256(decoded60)).to.equal(hash60);

    // 70 KB (> 64 KB cap) should return compact inline SVG placeholder
    const len70 = 70 * 1024;
    const payload70 = ethers.randomBytes(len70);
    const hash70 = ethers.keccak256(payload70);

    await (
      await vault.mintWithFirstChunk(
        {
          name: "Large 70KB",
          description: "Above 64KB inline cap",
          collection: "Bench",
          mimeType: "image/jpeg",
          width: 1024,
          height: 1024,
          totalBytes: len70,
          expectedChunks: 5,
          contentHash: hash70
        },
        payload70.slice(0, chunkSize)
      )
    ).wait();
    for (let i = 1; i < 5; i++) {
      const part = payload70.slice(i * chunkSize, Math.min(len70, (i + 1) * chunkSize));
      await (await vault.appendChunk(2, i, part, { gasLimit: 5000000 })).wait();
    }

    const gas70 = await vault.tokenURI.estimateGas(2);
    console.log(`    [bench] tokenURI(70KB placeholder) gas = ${gas70.toString()}`);
    expect(Number(gas70)).to.be.lessThan(2000000);

    const uri70: string = await vault.tokenURI(2);
    const parsed70 = JSON.parse(uri70.slice("data:application/json;utf8,".length));
    expect(parsed70.image.startsWith("data:image/svg+xml;base64,")).to.equal(true);
    const svg70 = Buffer.from(parsed70.image.replace("data:image/svg+xml;base64,", ""), "base64").toString("utf8");
    expect(svg70).to.include("COINTMU VAULT #2");
    expect(svg70).to.include("Open in dweb-nft Vault");
    expect(parsed70.contentHash).to.equal(hash70);
    expect(parsed70.totalBytes).to.equal(len70);
  });

  it("should support multi-chunk upload (40 KB across 3 chunks) and enforce ordering & ownership", async function () {
    const chunkSize = 16384;
    const totalLen = 40000;
    const payload = ethers.randomBytes(totalLen);
    const hash = ethers.keccak256(payload);

    const chunk0 = payload.slice(0, chunkSize);
    const chunk1 = payload.slice(chunkSize, chunkSize * 2);
    const chunk2 = payload.slice(chunkSize * 2);

    await (
      await vault.mintWithFirstChunk(
        {
          name: "Large Binary Art",
          description: "40KB multi-chunk SSTORE2 test",
          collection: "Multi",
          mimeType: "image/png",
          width: 1024,
          height: 1024,
          totalBytes: totalLen,
          expectedChunks: 3,
          contentHash: hash
        },
        chunk0
      )
    ).wait();

    let meta = await vault.getTokenMeta(1);
    expect(meta.finalized).to.equal(false);
    expect(Number(meta.uploadedChunks)).to.equal(1);

    const vaultUser2 = vault.connect(user2) as ethers.Contract;
    let reverted = false;
    try {
      await vaultUser2.appendChunk.staticCall(1, 1, chunk1);
    } catch {
      reverted = true;
    }
    expect(reverted).to.equal(true);

    reverted = false;
    try {
      await vault.appendChunk.staticCall(1, 2, chunk2);
    } catch {
      reverted = true;
    }
    expect(reverted).to.equal(true);

    await (await vault.appendChunk(1, 1, chunk1)).wait();
    // Explicit gasLimit avoids Hardhat EDR's stale-block estimateGas cache for same-calldata chunk2
    await (await vault.appendChunk(1, 2, chunk2, { gasLimit: 5000000 })).wait();

    meta = await vault.getTokenMeta(1);
    expect(meta.finalized).to.equal(true);
    expect(Number(meta.uploadedChunks)).to.equal(3);

    const reconstructedHex = await vault.getImageBytes(1);
    expect(ethers.keccak256(reconstructedHex)).to.equal(hash);

    const ptrs = Array.from(await vault.getChunkPointers(1)) as string[];
    expect(ptrs.length).to.equal(3);
    const parts: Uint8Array[] = [];
    for (const ptr of ptrs) {
      const code = await provider.getCode(ptr);
      parts.push(ethers.getBytes(code).slice(1));
    }
    const merged = Buffer.concat(parts.map((p) => Buffer.from(p)));
    expect(merged.length).to.equal(totalLen);
    expect(ethers.keccak256(merged)).to.equal(hash);
  });

  it("should handle ERC-721 approve, transferFrom, safeTransferFrom, and burn", async function () {
    const data = Buffer.from("tiny-img", "utf8");
    await (
      await vault.mintWithFirstChunk(
        {
          name: "Transferable NFT",
          description: "Transfer test",
          collection: "Test",
          mimeType: "image/png",
          width: 1,
          height: 1,
          totalBytes: data.length,
          expectedChunks: 1,
          contentHash: ethers.keccak256(data)
        },
        data
      )
    ).wait();

    const ownerAddr = await owner.getAddress();
    const user2Addr = await user2.getAddress();

    await (await vault.approve(user2Addr, 1)).wait();
    expect(await vault.getApproved(1)).to.equal(user2Addr);

    const vaultUser2 = vault.connect(user2) as ethers.Contract;
    await (await vaultUser2.transferFrom(ownerAddr, user2Addr, 1)).wait();
    expect(await vault.ownerOf(1)).to.equal(user2Addr);
    expect(Number(await vault.balanceOf(ownerAddr))).to.equal(0);
    expect(Number(await vault.balanceOf(user2Addr))).to.equal(1);

    await (
      await vaultUser2["safeTransferFrom(address,address,uint256)"](user2Addr, ownerAddr, 1)
    ).wait();
    expect(await vault.ownerOf(1)).to.equal(ownerAddr);

    await (await vault.burn(1)).wait();
    expect(Number(await vault.activeTokenCount())).to.equal(0);
    const active = await vault.getAllActiveTokens();
    expect(active.length).to.equal(0);
  });
});
