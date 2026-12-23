FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 ca-certificates
RUN npm ci --omit=dev --omit=optional --ignore-scripts && \
    npm install --prefix /cpu --ignore-scripts @node-llama-cpp/linux-x64@3.22.5 && \
    cp -R /cpu/node_modules/@node-llama-cpp node_modules/ && \
    npm cache clean --force && mkdir /store && chown node:node /store
COPY fetch-model.js ./
RUN node fetch-model.js
COPY inference.js check-runtime.js ./
RUN node check-runtime.js
COPY public ./public
COPY data ./data
COPY server.js genie.js commerce.js planner.js inference.js ./
ENV NODE_ENV=production DB_PATH=/store/twiggy.sqlite PORT=3000
EXPOSE 3000
CMD ["sh","-c","chown node:node /store && exec su -s /bin/sh node -c 'exec node server.js'"]
