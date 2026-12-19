# Nightly backup: a Postgres dump plus the uploaded files (dispute evidence, practical photos, social media), sent
# encrypted to any S3-compatible bucket with restic. pg_dump comes from the Postgres 17 image (dumps 16 and 17).
FROM postgres:17-alpine
RUN apk add --no-cache restic ca-certificates tzdata
COPY backup.sh /usr/local/bin/hourpay-backup
RUN chmod +x /usr/local/bin/hourpay-backup && mkdir -p /backup
ENTRYPOINT ["hourpay-backup"]
CMD ["daily"]
