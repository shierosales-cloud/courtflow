PRAGMA defer_foreign_keys=TRUE;
CREATE TABLE cf_accounts (id TEXT NOT NULL PRIMARY KEY, email TEXT NOT NULL, email_key TEXT NOT NULL UNIQUE, email_confirmed_at TEXT, banned_until TEXT, deleted_at TEXT, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'), updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'), raw_user_meta_data TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(raw_user_meta_data)), raw_app_meta_data TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(raw_app_meta_data)));

CREATE TABLE cf_feedback (
 id TEXT NOT NULL PRIMARY KEY,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 data TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(data))
);
CREATE TABLE cf_live (
 code TEXT NOT NULL PRIMARY KEY CHECK(length(code) BETWEEN 8 AND 32 AND code NOT GLOB '*[^A-Za-z0-9]*'),
 user_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE,
 data TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(data)),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z')
);
CREATE TABLE cf_loyalty_programs (
 id TEXT NOT NULL PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE UNIQUE,
 is_active INTEGER NOT NULL DEFAULT 0,
 stamp_target INTEGER NOT NULL DEFAULT 10 CHECK(stamp_target BETWEEN 3 AND 20),
 config TEXT NOT NULL DEFAULT '{"subtitle":"Play more. Earn more.","stampIcon":"pickleball","textColor":"#FFFFFF","cardLayout":"classic","accentColor":"#D8B66F","programName":"Club Rewards","rewardTitle":"1 FREE OPEN-PLAY SESSION","primaryColor":"#173F36","backgroundMode":"overlay","mutedTextColor":"#DCE9E2","secondaryColor":"#285448","welcomeMessage":"Collect stamps when you attend eligible sessions.","emptyStampColor":"#315E50","earnedStampColor":"#D8B66F"}' CHECK(json_valid(config)),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z')
);
CREATE TABLE cf_player_profiles (
 id TEXT NOT NULL PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE,
 display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 40),
 display_name_key TEXT NOT NULL CHECK(length(display_name_key)>0),
 full_name TEXT NOT NULL DEFAULT '' CHECK(length(full_name)<=80),
 level INTEGER NOT NULL DEFAULT 3 CHECK(level BETWEEN 1 AND 7),
 whatsapp TEXT NOT NULL DEFAULT '' CHECK(length(whatsapp)<=30),
 photo TEXT,
 edit_hash TEXT NOT NULL UNIQUE,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 gender TEXT NOT NULL DEFAULT '' CHECK(gender IN ('','M','W')),
 birthday TEXT,
 edit_token TEXT
);
CREATE TABLE cf_loyalty_members (
 id TEXT NOT NULL PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE,
 program_id TEXT NOT NULL REFERENCES cf_loyalty_programs(id) ON DELETE CASCADE,
 player_profile_id TEXT NOT NULL REFERENCES cf_player_profiles(id) ON DELETE RESTRICT,
 card_number TEXT NOT NULL UNIQUE,
 card_token_hash TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','revoked')),
 total_stamps INTEGER NOT NULL DEFAULT 0 CHECK(total_stamps>=0),
 enrolled_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 consent_policy_version TEXT NOT NULL DEFAULT '1.2',
 consent_source TEXT NOT NULL DEFAULT 'registration',
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 membership_type TEXT DEFAULT 'pay-per-play' CHECK(membership_type IN ('founding','monthly','pay-per-play')),
 cycle_start INTEGER NOT NULL DEFAULT 0 CHECK(cycle_start>=0),
 UNIQUE(program_id,player_profile_id)
);
CREATE TABLE cf_loyalty_rewards (
 id TEXT NOT NULL PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE,
 member_id TEXT NOT NULL REFERENCES cf_loyalty_members(id) ON DELETE RESTRICT,
 milestone_no INTEGER NOT NULL CHECK(milestone_no>0),
 reward_type TEXT NOT NULL DEFAULT 'free_open_play',
 redemption_code TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('available','redeemed','cancelled')),
 issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 redeemed_at TEXT,
 redeemed_by TEXT REFERENCES cf_accounts(id),
 redeemed_session_name TEXT,
 UNIQUE(member_id,milestone_no)
);
CREATE TABLE cf_loyalty_transactions (
 id TEXT NOT NULL PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE,
 member_id TEXT NOT NULL REFERENCES cf_loyalty_members(id) ON DELETE RESTRICT,
 transaction_type TEXT NOT NULL CHECK(transaction_type IN ('stamp_award','manual_adjustment','stamp_reversal')),
 stamp_delta INTEGER NOT NULL,
 session_key TEXT,
 session_name TEXT,
 reason TEXT,
 created_by TEXT REFERENCES cf_accounts(id),
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z')
);
CREATE TABLE cf_loyalty_vouchers (
 id TEXT NOT NULL PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE,
 player_profile_id TEXT NOT NULL REFERENCES cf_player_profiles(id) ON DELETE CASCADE,
 award_type TEXT NOT NULL CHECK(award_type IN ('top_overall','top_men','top_women','most_improved','manual')),
 label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 40),
 session_key TEXT,
 session_name TEXT,
 redemption_code TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'available' CHECK(status IN ('pending','available','redeemed','cancelled')),
 issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 expires_at TEXT,
 redeemed_at TEXT,
 redeemed_by TEXT REFERENCES cf_accounts(id),
 redeemed_session_name TEXT
);
CREATE TABLE cf_profile_invites (
 id TEXT NOT NULL PRIMARY KEY,
 owner_id TEXT NOT NULL REFERENCES cf_accounts(id) ON DELETE CASCADE,
 token_hash TEXT NOT NULL UNIQUE,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z'),
 revoked_at TEXT
);
CREATE TABLE cf_state (
 user_id TEXT NOT NULL PRIMARY KEY REFERENCES cf_accounts(id) ON DELETE CASCADE,
 data TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(data)),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%f','now') || '000Z')
);
CREATE INDEX cf_feedback_created_at_idx ON cf_feedback(created_at DESC);
CREATE INDEX cf_loyalty_members_owner_idx ON cf_loyalty_members(owner_id,status);
CREATE UNIQUE INDEX cf_loyalty_one_stamp_per_session
 ON cf_loyalty_transactions(member_id,session_key)
 WHERE transaction_type='stamp_award' AND session_key IS NOT NULL;
CREATE INDEX cf_loyalty_rewards_owner_status_idx
 ON cf_loyalty_rewards(owner_id,status,issued_at DESC);
CREATE INDEX cf_loyalty_tx_owner_created_idx
 ON cf_loyalty_transactions(owner_id,created_at DESC);
CREATE UNIQUE INDEX cf_loyalty_voucher_one_per_award_session
 ON cf_loyalty_vouchers(player_profile_id,session_key,award_type)
 WHERE session_key IS NOT NULL;
CREATE INDEX cf_loyalty_vouchers_owner_idx
 ON cf_loyalty_vouchers(owner_id,status,issued_at DESC);
CREATE INDEX cf_loyalty_vouchers_profile_idx
 ON cf_loyalty_vouchers(player_profile_id,status);
CREATE INDEX cf_player_profiles_owner_name_idx
 ON cf_player_profiles(owner_id,lower(display_name));
CREATE UNIQUE INDEX cf_player_profiles_unique_name_idx
 ON cf_player_profiles(owner_id,display_name_key);