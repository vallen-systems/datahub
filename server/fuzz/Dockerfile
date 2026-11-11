FROM schemathesis/schemathesis:v4.33.0
# Found in the working directory, /app.
COPY schemathesis.toml .
ENTRYPOINT ["schemathesis", "run"]
