FROM schemathesis/schemathesis:v4.34.4
# Found in the working directory, /app.
COPY schemathesis.toml .
ENTRYPOINT ["schemathesis", "run"]
