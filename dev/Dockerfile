FROM postgres:latest

EXPOSE 5432

HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=5 \
  CMD pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"
