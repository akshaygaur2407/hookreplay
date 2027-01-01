FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# empty: the app calls the API on the same address that served it
ENV VITE_API_URL=
RUN npm run build

FROM python:3.14-slim
WORKDIR /app
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt alembic
COPY backend/ ./
COPY --from=web /web/dist ./static
ENV STATIC_DIR=/app/static
RUN useradd --create-home app
USER app
# one worker: the live feed, rate limits and chaos runs live in memory
CMD ["sh", "-c", "alembic upgrade head && exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-10000} --workers 1 --timeout-graceful-shutdown 3"]
