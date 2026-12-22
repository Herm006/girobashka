FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev
COPY api.js peer.js ./
EXPOSE 8080 9000
CMD ["node", "api.js"]
