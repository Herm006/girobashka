# Multiplayer service

The GitHub Pages site remains static. This service supplies PeerServer signaling and a small API; Coturn is a separate ICE relay. PeerServer does not relay game traffic, and TURN does not provide room signaling.

## Required deployment

1. Provision a Linux host with a public IPv4 address and point `game.example.com` to it. Open TCP 80/443 for Caddy, UDP/TCP 3478 for TURN, TCP 5349 for TURN over TLS, and UDP 49160-49200 for Coturn relay traffic.
2. Install Docker Engine and the Docker Compose plugin.
3. Copy `.env.example` to `.env`. Set `APP_DOMAIN`, `PEER_HOST`, and the exact GitHub Pages origin, for example `https://account.github.io` (no path or trailing slash). Keep `.env` private.
4. Deploy the API, PeerServer, and HTTPS reverse proxy with `docker compose -f compose.yml up -d --build`. Caddy obtains the HTTPS certificate for `APP_DOMAIN`.
5. Set the site's `MULTIPLAYER_API` meta value in `index.html` to `https://game.example.com`, then publish the updated page to GitHub Pages.
6. Confirm `https://game.example.com/api/health` reports `ok: true`. `/api/config` should return the public PeerServer settings. The public PeerServer key is a namespace, not a secret.

## Optional Coturn

TURN is deliberately disabled until configured. Create a random shared secret of at least 32 characters with `openssl rand -hex 32`, then set `TURN_SHARED_SECRET`, `TURN_REALM`, and `TURN_PUBLIC_IP` in the private `.env`. Set `TURN_URLS` to the actual service URLs, for example:

`turn:game.example.com:3478?transport=udp,turn:game.example.com:3478?transport=tcp,turns:game.example.com:5349?transport=tcp`

The API generates Coturn REST credentials with a short expiry; the permanent shared secret stays on the server. Restart the API to load the private settings. For a Coturn TLS certificate, first wait for Caddy to obtain its HTTPS certificate, then issue a separate certificate into the shared Certbot volume:

`docker compose -f compose.yml --profile cert run --rm certbot certonly --webroot -w /var/www/certbot -d game.example.com --email admin@example.com --agree-tos --no-eff-email`

Start Coturn only after that succeeds: `docker compose -f compose.yml --profile turn up -d coturn`. Coturn must be reachable through the firewall and any cloud security group, including UDP ports 49160-49200. Renew the Certbot certificate periodically with `docker compose -f compose.yml --profile cert run --rm certbot renew --webroot -w /var/www/certbot`, then restart Coturn so it loads the renewed keypair. If credentials or relay reachability are not configured, the browser will use STUN only and the app must not describe the connection as TURN-backed.

## Environment

- `APP_DOMAIN`: public HTTPS hostname for API and PeerServer.
- `GITHUB_PAGES_ORIGIN`: exact browser origin allowed by API and PeerServer CORS.
- `API_PORT`, `PEER_HOST`, `PEER_PORT`, `PEER_PATH`, `PEER_SECURE`, `PEER_PUBLIC_KEY`, `PEER_INTERNAL_PORT`: signaling and API endpoints. `PEER_PUBLIC_KEY` is public and is not authentication.
- `STUN_URLS`: comma-separated STUN URLs.
- `TURN_URLS`, `TURN_SHARED_SECRET`, `TURN_REALM`, `TURN_TTL_SECONDS`, `TURN_REQUESTS_PER_MINUTE`: optional Coturn REST credentials. Only the API reads the permanent secret.
- `TURN_PUBLIC_IP`: Coturn public address advertised to ICE clients. Certbot stores the Coturn TLS certificate in a private Docker volume mounted read-only into Coturn.

## Tests and operational limitations

Run the API unit tests with `cd server && npm ci && npm test`. CORS is an origin restriction, not authentication; the Caddy proxy additionally checks the WebSocket `Origin`. PeerJS's public key and peer ID are not authentication credentials; use long, random room codes, HTTPS, rate limits, and host-side message validation. A malicious guest can still send plausible but unfair game state. Test from at least two independent networks and mobile devices before advertising TURN or five-player reliability. GitHub Pages cannot host the API, PeerServer, or Coturn process.
