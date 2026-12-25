# Contract: File Uploads & Direct Message Media (`FR-024`–`FR-029`, `O6`, `N3`)

**Spec**: [spec.md](../spec.md) | **Constitution**: v1.7.0 (Articles VI, VII, IX)

---

## 1. General Upload Endpoint — `POST /api/upload`

### Middleware Chain (in exact execution order)

1. `authorizeUser` (`401` missing token; `403` invalid/expired/fingerprint/CSRF — with `success: false`)
2. `uploadLimiter` (dedicated tier, `RATE_LIMIT_UPLOAD_WINDOW_MS` default `60000`, `RATE_LIMIT_UPLOAD_MAX` default `10` req/min/authenticated user; `429` + `Retry-After` + `OR-002` JSON log with `type: 'UPLOAD_LIMIT'`, `code: 'UPLOAD_LIMIT_EXCEEDED'`)
3. `upload.single('file')` (`multer.memoryStorage()`, `limits.fileSize = config.upload_max_size_bytes` = `5242880` bytes -> `413` `'File exceeds 5MB size limit'`)

### Validation & Storage Rules

| Step | Check | Failure Status | Behavior |
|---|---|---|---|
| 1 | `req.file` present | `400` | `'No file uploaded'`; nothing written |
| 2 | `validateOriginalFilename(req.file.originalname)` | `400` | Rejects `/`, `\`, `..`, `\0`, and case-insensitive `%2e%2e`, `%2f`, `%5c`; NEVER silently sanitized (`FR-024`) |
| 3 | `validateFolderName(folder)` | `400` | Must be in `['posts', 'profiles', 'covers']` (default `'posts'`); logs `UPLOAD_VALIDATION` warning |
| 4 | `detectValidatedImageMime(req.file.buffer, config.upload_allowed_mimes)` | `400` | Magic-byte inspection; accepts `image/jpeg` (`jpg`), `image/png` (`png`), `image/webp` (`webp`), `image/gif` (`gif`); client `Content-Type` and original extension ignored |
| 5 | Storage root & containment | `400` / `500` | Root = `UPLOAD_STORAGE_DIR` (default `public/images`, resolved relative to `server/` when relative); `path.resolve(uploadPath, fileName)` must start with `uploadPath + path.sep`; missing subdirs created recursively; unwritable root responds `500` `'Internal server error during file processing'` without leaking filesystem paths |
| 6 | Filename generation | — | `${randomUUID()}.${detected.ext}` (UUIDv4, zero collision risk, zero client input) |

### Response Contract (`200`)

Unchanged from pre-015:
```json
{
  "success": true,
  "data": "api/images/posts/<uuid-v4>.<ext>"
}
```

### Static Serving — `GET /api/images/:folder/:filename`

- Serves from `resolveUploadStorageRoot()` (same `UPLOAD_STORAGE_DIR` root as `POST /api/upload`).
- Sets `X-Content-Type-Options: nosniff` on every static response (`FR-026`).
- Legacy files stored before Spec 015 remain reachable at their existing URLs.

---

## 2. Direct Message Media — `GET /api/messages/media/:namespace/:filename` (`FR-029`, `N3`)

### Access-Control Regimes (Spec 012 Rules, Proven by Tests)

| Namespace | Authorization Rule | Unauthenticated | Bad Namespace / Filename / Traversal | Unauthorized Caller | Missing File |
|---|---|---|---|---|---|
| `attachments` | Caller must be sender (`deleted_by_sender = FALSE`) OR recipient (`deleted_by_recipient = FALSE`) of a `messages` row referencing `/api/messages/media/attachments/<filename>` | `401` | `400` (not `200`) | `404` `'Media not found'` (hides file existence) | `404` `'Media not found'` |
| `previews` | Capability URL: any authenticated user who knows the unguessable UUIDv4 filename | `401` | `400` (not `200`) | n/a (shared cached thumbnail per Spec 012) | `404` `'Media not found'` |

### Response Headers (`200`)

- `Content-Type`: mapped from verified extension (`image/jpeg`, `image/png`, `image/webp`)
- `Content-Length`: exact file size
- `Cache-Control: private, max-age=86400, immutable`
- `X-Content-Type-Options: nosniff`

### DM Upload MIME Allow-List Separation (`FR-026`)

- `detectValidatedImageMime` keeps its default `allowedMimes = config.dm_allowed_image_mimes` (`['image/jpeg', 'image/png', 'image/webp']`).
- Adding `'image/gif': 'gif'` to `MIME_TO_EXT` enables GIFs on `POST /api/upload` **without** enabling GIFs on `POST /api/messages/:recipientId` (which continues returning `400` for GIFs).
