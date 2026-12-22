import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

const schemaPath =
  "./courtflow-api-test/migrations/0001_initial_courtflow_schema.sql";

const accountsPath = "./courtflow-backup/accounts.sql";
const dataPath = "./courtflow-backup/data.sql";
const outputPath = "./courtflow-backup/d1_firebase_import.sql";

const primaryKeys = {
  cf_accounts: "id",
  cf_feedback: "id",
  cf_live: "code",
  cf_loyalty_programs: "id",
  cf_player_profiles: "id",
  cf_loyalty_members: "id",
  cf_loyalty_rewards: "id",
  cf_loyalty_transactions: "id",
  cf_loyalty_vouchers: "id",
  cf_profile_invites: "id",
  cf_state: "user_id",
};

const timestampColumns = new Set([
  "created_at",
  "updated_at",
  "enrolled_at",
  "issued_at",
  "redeemed_at",
  "expires_at",
  "revoked_at",
  "email_confirmed_at",
  "banned_until",
  "deleted_at",
]);

let stage = "Reading backup files";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function decode(value) {
  if (value === "\\N") return null;

  const parts = [];
  let last = 0;

  const escapes = {
    b: "\b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
    "\\": "\\",
  };

  for (const match of value.matchAll(
    /\\(?:[0-7]{1,3}|x[0-9a-fA-F]{1,2}|[\s\S])/g
  )) {
    parts.push(Buffer.from(value.slice(last, match.index)));

    const token = match[0].slice(1);

    if (/^[0-7]{1,3}$/.test(token)) {
      parts.push(Buffer.from([parseInt(token, 8)]));
    } else if (/^x[0-9a-fA-F]{1,2}$/.test(token)) {
      parts.push(Buffer.from([parseInt(token.slice(1), 16)]));
    } else {
      parts.push(Buffer.from(escapes[token] ?? token));
    }

    last = match.index + match[0].length;
  }

  parts.push(Buffer.from(value.slice(last)));

  return new TextDecoder("utf-8", {
    fatal: true,
  }).decode(Buffer.concat(parts));
}

function readCopy(path) {
  const lines = fs.readFileSync(path, "utf8").split(/\r?\n/);
  const tables = new Map();

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(
      /^COPY (\w+\.\w+) \((.+)\) FROM stdin;$/
    );

    if (!match) continue;

    const table = match[1];
    const columns = match[2].split(",").map(x => x.trim());
    const records = [];

    assert(!tables.has(table), "Repeated COPY section");

    i++;

    while (i < lines.length && lines[i] !== "\\.") {
      const fields = lines[i].split("\t").map(decode);

      assert(
        fields.length === columns.length,
        "COPY column count mismatch"
      );

      records.push(
        Object.fromEntries(
          columns.map((column, index) => [column, fields[index]])
        )
      );

      i++;
    }

    assert(i < lines.length, "Missing COPY terminator");

    tables.set(table, records);
  }

  return tables;
}

function normalizeTimestamp(value) {
  if (value === null) return null;

  const match = value.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/
  );

  assert(match, "Unsupported timestamp format");

  let zone = match[4];

  if (/^[+-]\d{2}$/.test(zone)) zone += ":00";

  if (/^[+-]\d{4}$/.test(zone)) {
    zone = zone.slice(0, 3) + ":" + zone.slice(3);
  }

  const date = new Date(`${match[1]}T${match[2]}${zone}`);

  assert(!Number.isNaN(date.getTime()), "Invalid timestamp");

  const fraction = (match[3] ?? "").padEnd(6, "0");

  return date.toISOString().slice(0, 19) + "." + fraction + "Z";
}

function normalizeName(value) {
  return value
    .replace(/^ +| +$/g, "")
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

function normalizeRecord(record) {
  const result = { ...record };

  for (const column of Object.keys(result)) {
    if (timestampColumns.has(column)) {
      result[column] = normalizeTimestamp(result[column]);
    }

    if (column === "is_active") {
      assert(
        result[column] === "t" || result[column] === "f",
        "Invalid boolean"
      );

      result[column] = result[column] === "t" ? "1" : "0";
    }
  }

  return result;
}

function quote(value) {
  if (value === null) return "NULL";

  return "'" + String(value).replace(/'/g, "''") + "'";
}

function identifier(value) {
  assert(/^[a-z_][a-z0-9_]*$/.test(value), "Invalid identifier");

  return `"${value}"`;
}

function chunks(value, size = 4000) {
  const characters = Array.from(value);
  const result = [];

  for (let i = 0; i < characters.length; i += size) {
    result.push(characters.slice(i, i + size).join(""));
  }

  return result;
}

try {
  const authTables = readCopy(accountsPath);
  const applicationTables = readCopy(dataPath);

  const users = authTables.get("auth.users") ?? [];
  const identities = authTables.get("auth.identities") ?? [];

  assert(users.length === 3, "Unexpected account count");
  assert(identities.length === 3, "Unexpected identity count");
  assert(applicationTables.size === 10, "Unexpected table count");

  const records = new Map();

  stage = "Preparing account records";

  const accounts = users.map(user => {
    assert(user.email, "Account has no email");

    assert(
      /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(
        user.encrypted_password ?? ""
      ),
      "Unsupported password hash"
    );

    assert(
      user.is_sso_user !== "t" && user.is_anonymous !== "t",
      "Unsupported account type"
    );

    assert(
      identities.filter(
        identity =>
          identity.user_id === user.id &&
          identity.provider === "email"
      ).length === 1,
      "Unsupported identity mapping"
    );

    return normalizeRecord({
      id: user.id,
      email: user.email,
      email_key: user.email.trim().toLowerCase(),
      
      email_confirmed_at: user.email_confirmed_at,
      banned_until: user.banned_until,
      deleted_at: user.deleted_at,
      created_at: user.created_at,
      updated_at: user.updated_at,
      raw_user_meta_data: user.raw_user_meta_data ?? "{}",
      raw_app_meta_data: user.raw_app_meta_data ?? "{}",
    });
  });

  records.set("cf_accounts", accounts);

  stage = "Preparing application records";

  for (const table of Object.keys(primaryKeys)) {
    if (table === "cf_accounts") continue;

    const source = applicationTables.get(`public.${table}`);

    assert(source, "Missing application table");

    const converted = source.map(record => {
      const result = normalizeRecord(record);

      if (table === "cf_player_profiles") {
        result.display_name_key = normalizeName(
          result.display_name
        );
      }

      return result;
    });

    records.set(table, converted);
  }

  const applicationCount = [...records.entries()]
    .filter(([table]) => table !== "cf_accounts")
    .reduce((total, [, rows]) => total + rows.length, 0);

  assert(
    applicationCount === 212,
    "Unexpected application record count"
  );

  stage = "Generating import statements";

  const statements = [
    'CREATE TABLE "courtflow_import_stage" ("field" TEXT NOT NULL PRIMARY KEY, "value" TEXT NOT NULL);',
  ];

  for (const [table, rows] of records) {
    for (const record of rows) {
      const columns = Object.keys(record);
      const largeFields = [];

      const values = columns.map(column => {
        const value = record[column];

        if (
          value !== null &&
          Buffer.byteLength(String(value), "utf8") > 4000
        ) {
          largeFields.push({
            column,
            value: String(value),
          });

          return `(SELECT "value" FROM "courtflow_import_stage" WHERE "field"=${quote(column)})`;
        }

        return quote(value);
      });

      for (const field of largeFields) {
        statements.push(
          `INSERT INTO "courtflow_import_stage" ("field","value") VALUES (${quote(field.column)},'');`
        );

        for (const chunk of chunks(field.value)) {
          statements.push(
            `UPDATE "courtflow_import_stage" SET "value"="value"||${quote(chunk)} WHERE "field"=${quote(field.column)};`
          );
        }
      }

      statements.push(
        `INSERT INTO ${identifier(table)} (${columns.map(identifier).join(",")}) VALUES (${values.join(",")});`
      );

      if (largeFields.length > 0) {
        statements.push('DELETE FROM "courtflow_import_stage";');
      }
    }
  }

  statements.push('DROP TABLE "courtflow_import_stage";');

  stage = "Creating in-memory validation database";

  const db = new DatabaseSync(":memory:");

  db.exec(
    fs.readFileSync(schemaPath, "utf8")
  );

  db.exec("PRAGMA foreign_keys=ON;");
  db.exec("PRAGMA defer_foreign_keys=OFF;");
  db.exec("BEGIN;");

  for (let i = 0; i < statements.length; i++) {
    stage = `Validating SQL statement ${i + 1}`;

    db.exec(statements[i]);
  }

  stage = "Validating foreign keys";

  db.exec("COMMIT;");

  assert(
    db.prepare("PRAGMA foreign_key_check").all().length === 0,
    "Foreign key validation failed"
  );

  stage = "Comparing imported records";

  let verified = 0;

  for (const [table, rows] of records) {
    const key = primaryKeys[table];

    const count = db.prepare(
      `SELECT COUNT(*) AS n FROM ${identifier(table)}`
    ).get().n;

    assert(count === rows.length, "Table record count mismatch");

    const find = db.prepare(
      `SELECT * FROM ${identifier(table)} WHERE ${identifier(key)}=?`
    );

    for (const expected of rows) {
      const actual = find.get(expected[key]);

      assert(actual, "Imported record missing");

      for (const [column, value] of Object.entries(expected)) {
        const imported = actual[column];

        assert(
          imported === value ||
            (
              imported !== null &&
              imported !== undefined &&
              value !== null &&
              String(imported) === String(value)
            ),
          `Imported field mismatch in ${table}.${column}`
        );
      }

      verified++;
    }
  }

  stage = "Checking database integrity";

  assert(
    db.prepare("PRAGMA integrity_check").get().integrity_check === "ok",
    "Database integrity check failed"
  );

  db.close();

  stage = "Saving validated import file";

  const sql = statements.join("\n") + "\n";

  fs.writeFileSync(outputPath, sql, "utf8");

  console.log("Conversion and validation completed.");
  console.log("Accounts:", accounts.length);
  console.log("Email identities checked:", identities.length);
  console.log("Application records:", applicationCount);
  console.log("Total verified records:", verified);
  console.log("Tables:", records.size);
  console.log("Foreign key violations: 0");
  console.log("Database integrity: PASS");
  console.log("SQL statements:", statements.length);
  console.log("Output:", outputPath);

} catch (error) {
  console.error("Conversion failed during:", stage);

  if (error.code) {
    console.error("Error code:", error.code);
  } else if (error.name === "Error") {
    console.error("Reason:", error.message);
  } else {
    console.error("Error type:", error.name);
  }

  process.exitCode = 1;
}