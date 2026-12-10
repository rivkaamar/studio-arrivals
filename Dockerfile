FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json ./
COPY server/package.json server/package.json
COPY client/package.json client/package.json
RUN npm install

COPY server/src server/src
COPY client client
# VITE_DEMO=1 builds the public demo: quick sign-in buttons for each role.
ARG VITE_DEMO=
ENV VITE_DEMO=$VITE_DEMO
RUN npm run build --prefix client

ENV NODE_ENV=production
ENV PORT=3001
ENV STUDIO_DB=/data/studio.db

EXPOSE 3001

CMD ["node", "--disable-warning=ExperimentalWarning", "server/src/index.js"]
