# ==============================================================================
# Dockerfile for POkermon Texas Hold'em 2D Web Game (MySQL / Amazon RDS Ready)
# Multi-stage/Minimal production container based on Alpine Linux
# ==============================================================================

FROM node:22-alpine AS runtime

# Set environment
ENV NODE_ENV=production
ENV PORT=3000

# Install curl for container health check
RUN apk add --no-cache curl

# Create application directory
WORKDIR /app

# Copy package manifest and install production dependencies (mysql2)
COPY package.json ./
RUN npm install --omit=dev

# Copy application source code & SQL schema
COPY server.js ./
COPY db.js ./
COPY db-mysql.js ./
COPY index.html ./
COPY sql/ ./sql/
COPY scripts/ ./scripts/
COPY css/ ./css/
COPY js/ ./js/

# Ensure data directory exists for optional SQLite fallback & set permissions
RUN mkdir -p /app/data && chown -R node:node /app

# Run as unprivileged user for security compliance
USER node

# Expose HTTP port
EXPOSE 3000

# Container Healthcheck (polled by Docker / AWS ECS / App Runner agent)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3000/health || exit 1

# Start server
CMD ["node", "server.js"]
