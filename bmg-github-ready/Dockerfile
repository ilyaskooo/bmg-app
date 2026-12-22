FROM node:22-alpine

WORKDIR /app

# Copy application source (zero external npm dependencies)
COPY package.json server.js ./
COPY lib ./lib
COPY public ./public

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3456
ENV DATA_DIR=/data

# Persistent data mount point (attach a Volume to /data on Railway/Render/Fly)
RUN mkdir -p /data

EXPOSE 3456

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3456)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
