import { ethers } from 'ethers';
import fs from 'fs';
import path from 'path';

// Lossless 64x64 monochrome PNG emblem (safe raster format, zero SVG XSS surface)
const GENESIS_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAABJElEQVR42u3aywrDIBAF0OwD/YSs+oPZ9r9DtxUEEU0mo2R83F6YrCrpPURbH1m27T11Le5a15e+RmtPwFCA4/hOURJg/CdAAAEEEEAAAQQMBgjlPnt2sr7vH1fP3jMJafgEfHpf83WhOH2RYQhAHDp0JKWhPyCJ69vrDZ0BedDQXmnoCTiNGLfXGLoBrsIl7W8NfQBCrLy9bOgAqAhUBLYFVHcJZZezBQjp5b0Q5aC3BRSl1xsaASrSKw0tAHK/LwXkUw9bwO2orQDEtzVfD8TfdDVfF6r6tk+uB+buQgiDGOFnFOGPDGEqgTCZQ5hOIyxoEJaUCIt6hG0VhI0thK1FhM3d2DDx+YBFtTsf4BETAQQQQAABBBQD5n7tkm/uEvCHgB//G9DTzqAhUQAAAABJRU5ErkJggg==';

async function main() {
  const rpcUrl = process.env.CMU_RPC_URL;
  const privateKey = process.env.PRIVATE_KEY;
  const chainIdEnv = process.env.CMU_CHAIN_ID;

  if (!rpcUrl || !privateKey) {
    throw new Error('CMU_RPC_URL atau PRIVATE_KEY tidak tersedia. Jalankan lewat: cmu deploy -n mainnet -y');
  }

  const parsedChainId = chainIdEnv ? Number(chainIdEnv) : undefined;
  const chainId = parsedChainId && Number.isFinite(parsedChainId) ? parsedChainId : undefined;

  const provider = new ethers.JsonRpcProvider(rpcUrl, chainId);
  const wallet = new ethers.Wallet(privateKey.trim(), provider);

  const network = await provider.getNetwork();
  const resolvedChainId = Number(network.chainId);
  const balance = await provider.getBalance(wallet.address);

  console.log('Network :', rpcUrl, `(chain ID ${resolvedChainId})`);
  console.log('Deployer:', wallet.address);
  console.log('Balance :', ethers.formatEther(balance), 'CMU');

  const artifactPath = path.resolve(process.cwd(), 'artifacts', 'OnChainNFTVault.json');
  const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8'));

  const rawBytecode = artifact.bytecode ?? artifact.evm?.bytecode?.object;
  const bytecodeStr = typeof rawBytecode === 'string' ? rawBytecode : rawBytecode?.object;

  if (!artifact.abi || typeof bytecodeStr !== 'string' || bytecodeStr === '' || bytecodeStr === '0x') {
    throw new Error(`ABI atau bytecode tidak valid di ${artifactPath}`);
  }

  const bytecode = bytecodeStr.startsWith('0x') ? bytecodeStr : `0x${bytecodeStr}`;
  const factory = new ethers.ContractFactory(artifact.abi, bytecode, wallet);

  console.log('Mengirim transaksi deploy OnChainNFTVault...');
  const contract = await factory.deploy();
  const deployTx = contract.deploymentTransaction();
  console.log('Tx Hash :', deployTx?.hash);

  await contract.waitForDeployment();
  const address = await contract.getAddress();
  const receipt = deployTx ? await deployTx.wait() : null;
  console.log('OnChainNFTVault berhasil di-deploy ke:', address);

  // Mint starter raster PNG NFT #1 using SSTORE2 so gallery immediately shows a verified on-chain image
  const vault = new ethers.Contract(address, artifact.abi, wallet);
  const pngBytes = Buffer.from(GENESIS_PNG_BASE64, 'base64');
  const contentHash = ethers.keccak256(pngBytes);

  console.log(`Minting starter NFT #1 (${pngBytes.length} bytes, hash ${contentHash})...`);
  const mintTx = await vault.mintWithFirstChunk(
    {
      name: 'CointMU Genesis Vault #1',
      description:
        'NFT perdana yang 100% byte gambarnya disimpan langsung di private blockchain CointMU (Chain ID 1912) menggunakan SSTORE2 chunked storage.',
      collection: 'Genesis',
      mimeType: 'image/png',
      width: 64,
      height: 64,
      totalBytes: pngBytes.length,
      expectedChunks: 1,
      contentHash
    },
    pngBytes
  );
  const mintReceipt = await mintTx.wait();
  console.log(`  -> Token #1 berhasil di-mint (tx ${mintTx.hash}, block ${mintReceipt?.blockNumber}, gas ${mintReceipt?.gasUsed})`);

  const frontendDir = path.resolve(process.cwd(), 'frontend');
  fs.mkdirSync(frontendDir, { recursive: true });
  const configPath = path.join(frontendDir, 'config.json');
  const config = {
    appName: 'CointMU NFT Vault',
    networkName: 'CointMU Mainnet',
    chainId: resolvedChainId,
    symbol: 'CMU',
    rpcProxyPath: '/rpc',
    directRpcUrl: process.env.PUBLIC_RPC_URL || '',
    chunkSizeBytes: 16384,
    maxChunksPerToken: 512,
    maxTokenUriInlineBytes: 65536,
    contractAddress: address,
    deployer: wallet.address,
    txHash: deployTx?.hash ?? '',
    blockNumber: receipt?.blockNumber ?? null,
    deployedAt: new Date().toISOString()
  };
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  console.log('Frontend config diperbarui:', configPath);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
