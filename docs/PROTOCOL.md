# Upload protocol v1 (CodeGraph.exe → Forge)

Shapes: `contracts/graph-v2.js`. This file is the wire rules.

1. The admin opens Jira settings > Apps > CodeGraph. The page shows the upload URL (the Forge web trigger
   `codegraph-upload`) and creates an upload secret. The page shows the secret one time only.
2. CodeGraph.exe runs: `CodeGraph.exe --publish --solution <sln> --product <id> --source <id> --url <upload url> --secret <secret>`
   (the secret can also come from the env var `CODEGRAPH_UPLOAD_SECRET`). It needs no SQL Server.
3. CodeGraph.exe extracts the graph, then splits it into chunks. Each chunk body is UTF-8 JSON, at most 2 MiB.
   Chunk 0 has `meta`. A chunk can hold any mix of `nodes`, `edges` and `commits`.
4. Each request: `POST <url>`, `Content-Type: application/json`,
   header `x-codegraph-signature: sha256=<hex HMAC-SHA256(secret, raw body bytes)>`.
5. The server checks the signature with a constant-time compare. Bad or missing signature: HTTP 401, nothing stored.
6. The server stores the chunk under (sourceId, uploadId, index). A repeated chunk replaces the old copy (safe retry).
7. When all `total` chunks are stored, the server makes the new version live for that sourceId in one step,
   then deletes the old version. The response says `activated: true`.
8. Responses: 200 with UploadResponse JSON; 400 bad JSON or shape; 401 bad signature; 413 body too large; 500 server error.
   CodeGraph.exe retries a chunk 3 times on 429/5xx/network errors, with 2, 4, 8 second waits.
9. Privacy: nodes carry signatures, layers, file paths, lines, summaries and hashes. Never method bodies,
   never connection strings, never author emails.
