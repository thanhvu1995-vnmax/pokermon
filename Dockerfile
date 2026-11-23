# ==============================================================================
# Dockerfile for POkermon Texas Hold'em 2D Web Game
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

# Copy application manifest
COPY package.json ./

# Copy application source code
COPY server.js ./
COPY index.html ./
COPY css/ ./css/
COPY js/ ./js/

# Set file permissions for non-root user
RUN chown -R node:node /app

# Run as unprivileged user for security compliance
USER node

# Expose HTTP port
EXPOSE 3000

# Container Healthcheck (polled by Docker / AWS ECS agent)
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD curl -f http://localhost:3000/health || exit 1

# Start server
CMD ["node", "server.js"]
