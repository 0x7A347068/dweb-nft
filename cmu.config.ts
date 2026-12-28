export default {
  defaultNetwork: "mainnet",
  networks: {
    mainnet: {
      url: "http://<UPSTREAM_RPC_URL>",
      chainId: 1912,
      symbol: "CMU"
    },
    local: {
      url: "http://127.0.0.1:8585",
      chainId: 1912,
      symbol: "CMU"
    }
  },
  compiler: {
    settings: {
      evmVersion: "paris",
      viaIR: true,
      optimizer: {
        enabled: true,
        runs: 200
      }
    }
  }
};
