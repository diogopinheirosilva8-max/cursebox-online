# Para hospedagens que usam Docker (Fly.io, Koyeb, Railway, etc.). Sem dependências: só o Node.
FROM node:22-alpine
WORKDIR /app
COPY package.json server.js ./
COPY public ./public
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.js"]
