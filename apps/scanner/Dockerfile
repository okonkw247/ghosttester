# Build with the REPOSITORY ROOT as the context:
#   docker build -f apps/scanner/Dockerfile -t ghosttester-scanner .
#
# PLAYWRIGHT_VERSION must equal the "playwright" version in apps/scanner/package.json.
# The build fails early if it does not.
ARG PLAYWRIGHT_VERSION=1.65.2

# ---- build: install all deps, compile TypeScript ----
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble AS build
ARG PLAYWRIGHT_VERSION
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps ./apps
RUN npm ci -w apps/scanner
RUN node -e "const v=require('playwright/package.json').version; const w=process.env.PLAYWRIGHT_VERSION; if (v!==w) { console.error('Playwright npm version '+v+' does not match image version '+w); process.exit(1); }"
RUN npm run build -w apps/scanner

# ---- deps: production dependencies only ----
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble AS deps
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps ./apps
RUN npm ci -w apps/scanner --omit=dev

# ---- runtime: non-root, no secrets, no source ----
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps --chown=pwuser:pwuser /app/node_modules ./node_modules
COPY --from=build --chown=pwuser:pwuser /app/apps/scanner/dist ./apps/scanner/dist
COPY --from=build --chown=pwuser:pwuser /app/apps/scanner/package.json ./apps/scanner/package.json
USER pwuser
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/scanner/dist/main.js"]
