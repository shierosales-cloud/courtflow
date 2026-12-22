CREATE TABLE IF NOT EXISTS cf_asset_objects (
 path TEXT PRIMARY KEY NOT NULL,
 owner_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE,
 mime_type TEXT NOT NULL CHECK(mime_type IN ('image/png','image/jpeg','image/webp')),
 byte_size INTEGER NOT NULL CHECK(byte_size BETWEEN 1 AND 2097152),
 sha256 TEXT NOT NULL CHECK(length(sha256)=64),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 CHECK(substr(path,1,length(owner_id)+1)=owner_id||'/')
);
CREATE INDEX IF NOT EXISTS cf_asset_owner_idx ON cf_asset_objects(owner_id);
CREATE TABLE IF NOT EXISTS cf_asset_chunks (
 path TEXT NOT NULL REFERENCES cf_asset_objects(path) ON DELETE CASCADE,
 chunk_no INTEGER NOT NULL CHECK(chunk_no BETWEEN 0 AND 7),
 data BLOB NOT NULL CHECK(typeof(data)='blob' AND length(data) BETWEEN 1 AND 262144),
 PRIMARY KEY(path,chunk_no)
);
CREATE TRIGGER IF NOT EXISTS cf_asset_storage_quota
BEFORE INSERT ON cf_asset_objects
BEGIN
 SELECT CASE WHEN (SELECT coalesce(sum(byte_size),0) FROM cf_asset_objects WHERE owner_id=NEW.owner_id)+NEW.byte_size>52428800
 THEN RAISE(ABORT,'CF_ASSET_OWNER_QUOTA') END;
 SELECT CASE WHEN (SELECT coalesce(sum(byte_size),0) FROM cf_asset_objects)+NEW.byte_size>157286400
 THEN RAISE(ABORT,'CF_ASSET_TOTAL_QUOTA') END;
END;
