FROM schemathesis/schemathesis:v4.35.2
# Found in the working directory, /app.
COPY schemathesis.toml .
ENTRYPOINT ["schemathesis", "run"]
