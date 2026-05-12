FROM node:20-alpine

WORKDIR /app

# Backend dependencies
COPY backend/package*.json ./backend/
RUN cd backend && npm ci --omit=dev

# Copy source
COPY backend/ ./backend/
COPY *.html ./
COPY *.css ./
COPY *.svg ./
COPY *.ico ./
COPY js/ ./js/

# Data directory for JSON store (will be mounted as a volume)
RUN mkdir -p /app/backend/data

EXPOSE 3001

CMD ["node", "backend/server.js"]
