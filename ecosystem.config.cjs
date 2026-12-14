// pm2: `pm2 start ecosystem.config.cjs && pm2 save`
// One instance: WalletConnect pairings live in this process while the user approves.
module.exports = {
  apps: [
    {
      name: "xrpl-tools-root",
      script: "src/server.js",
      cwd: __dirname,
      // Some XRPL nodes behind a CDN accept WebSocket over IPv4 only.
      node_args: "--dns-result-order=ipv4first",
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      max_memory_restart: "512M",
      kill_timeout: 8000,
      env: { NODE_ENV: "production" }
    }
  ]
};
