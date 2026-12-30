FROM node:24-alpine

WORKDIR /app

# Copy application source (zero external npm dependencies required)
COPY package.json server.js ./
COPY src ./src
COPY public ./public

# Prepare persistent data & uploads directory
RUN mkdir -p /app/data/uploads

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    AMS_DATA_DIR=/app/data

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
