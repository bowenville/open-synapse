FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY bin ./bin
COPY src ./src
COPY public ./public
COPY workflows ./workflows
COPY scripts ./scripts
COPY config.example.yaml ./
RUN ln -s /app/bin/synapse.js /usr/local/bin/synapse
# config.yaml, .env and data/ all live in /data (mount it). See the README's Docker section.
ENV NODE_ENV=production SYNAPSE_HOME=/data npm_config_cache=/tmp/.npm SYNAPSE_DOCKER=1 HOST=0.0.0.0
EXPOSE 8080
VOLUME ["/data"]
# Non-root even with plain `docker run` (compose maps it to your own UID).
USER node
ENTRYPOINT ["node", "bin/synapse.js"]
CMD ["serve"]
