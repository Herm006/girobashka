'use strict';

const { PeerServer } = require('peer');
const { readConfig } = require('./api');

const config = readConfig();
const port = Number(process.env.PEER_INTERNAL_PORT || 9000);
const server = PeerServer({
  port,
  path: config.peerPath,
  key: config.peerKey,
  proxied: true,
  allow_discovery: false,
  concurrent_limit: 200,
  corsOptions: { origin: config.allowedOrigins },
});

server.on('connection', (client) => {
  console.log(`Peer connected: ${client.getId()}`);
});

server.on('disconnect', (client) => {
  console.log(`Peer disconnected: ${client.getId()}`);
});

server.on('error', (error) => {
  console.error('PeerServer error:', error.message);
});

console.log(`PeerServer listening on ${port}${config.peerPath}.`);
