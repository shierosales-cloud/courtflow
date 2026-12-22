CREATE TABLE cf_state_photos (
  owner_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE,
  ref TEXT NOT NULL CHECK(length(ref)=64 AND ref NOT GLOB '*[^0-9a-f]*'),
  photo TEXT NOT NULL CHECK(length(CAST(photo AS BLOB)) BETWEEN 1 AND 700000),
  byte_length INTEGER NOT NULL CHECK(byte_length=length(CAST(photo AS BLOB))),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(owner_id,ref)
);
