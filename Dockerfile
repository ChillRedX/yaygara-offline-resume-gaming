# Stage 1: Build the React application
FROM oven/bun:1.1.20-alpine AS build
WORKDIR /app


# Copy package manifests
COPY package.json bun.lock ./

# Install dependencies
RUN bun install --frozen-lockfile
# Copy the rest of the application source code
COPY . .
# Build the application for production
RUN bun run build
# Stage 2: Serve the application with a lightweight Nginx server
FROM nginx:1.25-alpine
# Copy the built static files from the build stage
COPY --from=build /app/dist /usr/share/nginx/html
# Create a custom Nginx configuration to support single-page application (SPA) routing.
# This ensures that refreshing the page on a route like /setup still loads the app.
# Hashed /assets/ are cached forever; everything else revalidates so updates and env.js changes show up immediately.
RUN cat <<'EOF' > /etc/nginx/conf.d/default.conf
server {
    listen 80;
    server_name localhost;
    root /usr/share/nginx/html;
    gzip on;
    gzip_types text/css application/javascript application/json image/svg+xml;

    location / {
        index index.html;
        try_files $uri $uri/ /index.html;
        add_header Cache-Control "no-cache";
    }

    location /assets/ {
        add_header Cache-Control "public, max-age=31536000, immutable";
    }
}
EOF
# Create an entrypoint script to inject runtime environment variables into a static file
RUN cat <<EOF > /docker-entrypoint.sh
#!/bin/sh
echo "window.__APP_ENV__ = {" > /usr/share/nginx/html/env.js
echo "  TELEMETRY_ENABLED: \"\${TELEMETRY_ENABLED}\"," >> /usr/share/nginx/html/env.js
echo "  TELEMETRY_URL: \"\${TELEMETRY_URL}\"," >> /usr/share/nginx/html/env.js
echo "  YM_COUNTER_ID: \"\${YM_COUNTER_ID}\"" >> /usr/share/nginx/html/env.js
echo "};" >> /usr/share/nginx/html/env.js
# Inject HEADER_JS (e.g. analytics snippet) before </head>; keep a pristine copy so restarts don't duplicate it
cd /usr/share/nginx/html
for f in index.html tr/index.html en/index.html; do
  [ -f "\$f.orig" ] || cp "\$f" "\$f.orig"
  awk '/<\/head>/ && ENVIRON["HEADER_JS"] != "" { print ENVIRON["HEADER_JS"] } { print }' "\$f.orig" > "\$f"
done
exec nginx -g "daemon off;"
EOF
RUN chmod +x /docker-entrypoint.sh

# Define default environment variables
ENV TELEMETRY_ENABLED=false
ENV TELEMETRY_URL=""
ENV HEADER_JS=""
ENV YM_COUNTER_ID=""

# Expose port 80 to the outside world
EXPOSE 80
# Start the entrypoint script
CMD ["/docker-entrypoint.sh"]