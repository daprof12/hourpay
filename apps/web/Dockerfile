# Hourpay web app: static build served by nginx, which also forwards /v1, /webhooks and /c/ to the API.
# Build from the repository root:  docker build -f apps/web/Dockerfile -t hourpay-web .
# Run with API_UPSTREAM set to the API's address, e.g. http://api:4000
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci -w @hourpay/web
COPY apps/web apps/web
COPY design-system design-system
RUN npm run build -w @hourpay/web

FROM nginx:1.27-alpine
ENV API_UPSTREAM=http://api:4000
COPY apps/web/deploy/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80
