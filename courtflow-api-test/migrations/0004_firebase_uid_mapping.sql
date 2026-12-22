ALTER TABLE cf_accounts ADD COLUMN firebase_uid TEXT;
UPDATE cf_accounts SET firebase_uid=id WHERE firebase_uid IS NULL;
CREATE UNIQUE INDEX cf_accounts_firebase_uid_unique ON cf_accounts(firebase_uid);
