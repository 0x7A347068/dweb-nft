import { ethers } from 'ethers';
import fs from 'fs';
import path from 'path';

const GENESIS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b0b0e"/>
      <stop offset="100%" stop-color="#19191f"/>
    </linearGradient>
    <linearGradient id="ring" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#f5f5f7"/>
      <stop offset="100%" stop-color="#52525b"/>
    </linearGradient>
  </defs>
  <rect width="800" height="800" fill="url(#bg)"/>
  <g stroke="#27272f" stroke-width="1" opacity="0.55">
    <path d="M0 160H800M0 320H800M0 480H800M0 640H800"/>
    <path d="M160 0V800M320 0V800M480 0V800M640 0V800"/>
  </g>
  <rect x="72" y="72" width="656" height="656" rx="44" fill="none" stroke="url(#ring)" stroke-width="2" opacity="0.8"/>
  <polygon points="400,210 555,300 555,480 400,570 245,480 245,300" fill="#121216" stroke="#f5f5f7" stroke-width="2.5"/>
  <polygon points="400,275 495,330 495,445 400,500 305,445 305,330" fill="none" stroke="#71717a" stroke-width="1.5"/>
  <circle cx="400" cy="390" r="34" fill="#f5f5f7"/>
  <text x="400" y="646" text-anchor="middle" fill="#f5f5f7" font-family="ui-monospace, Menlo, monospace" font-size="28" font-weight="700" letter-spacing="6">COINTMU VAULT #1</text>
  <text x="400" y="684" text-anchor="middle" fill="#a1a1aa" font-family="ui-monospace, Menlo, monospace" font-size="16" letter-spacing="3">100% ON-CHAIN · SSTORE2 · CHAIN 1912</text>
</svg>`;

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

  // Mint starter NFT #1 using SSTORE2 so gallery immediately shows a verified on-chain image
  const vault = new ethers.Contract(address, artifact.abi, wallet);
  const svgBytes = Buffer.from(GENESIS_SVG, 'utf8');
  const contentHash = ethers.keccak256(svgBytes);

  console.log(`Minting starter NFT #1 (${svgBytes.length} bytes, hash ${contentHash})...`);
  const mintTx = await vault.mintWithFirstChunk(
    {
      name: 'CointMU Genesis Vault #1',
      description:
        'NFT perdana yang 100% byte gambarnya disimpan langsung di private blockchain CointMU (Chain ID 1912) menggunakan SSTORE2 chunked storage.',
      collection: 'Genesis',
      mimeType: 'image/svg+xml',
      width: 800,
      height: 800,
      totalBytes: svgBytes.length,
      expectedChunks: 1,
      contentHash
    },
    svgBytes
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
    directRpcUrl: 'http://<IP-SERVER-LAN>:8585',
    upstreamRpcUrl: 'http://<UPSTREAM_RPC_URL>',
    chunkSizeBytes: 16384,
    maxChunksPerToken: 512,
    maxTokenUriInlineBytes: 204800,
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
