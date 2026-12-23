FROM node:22-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts --omit=dev && mkdir /store && chown node:node /store
COPY public ./public
COPY data ./data
COPY server.js genie.js commerce.js planner.js ./
ENV NODE_ENV=production DB_PATH=/store/twiggy.sqlite PORT=3000
EXPOSE 3000
CMD ["sh","-c","chown node:node /store && exec su -s /bin/sh node -c 'exec node server.js'"]
