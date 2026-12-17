import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { validateFields } from "../../supabase/functions/property-intake/fields.mjs";

const seed = {
  name: "TESTE Captação", phone: "65912345678", email: "intake@example.invalid",
  preferredTime: "Tarde", purpose: "venda", propertyType: "Casa", state: "MT",
  city: "Cidade de Teste", salePrice: 420000, totalArea: 160, bedrooms: 3, suites: 1,
  pool: true, heatedPool: true, notes: "x".repeat(1200)
};

test("Validação estruturada para casa, apartamento, terreno e locação", () => {
  assert.equal(validateFields(seed).notes.length, 1200);
  const apartment = validateFields({ ...seed, propertyType: "Apartamento", purpose: "locacao", rentPrice: 2600, floor: "3" });
  assert.equal(apartment.floor, "3");
  assert.equal(apartment.rentPrice, 2600);
  assert.equal(apartment.salePrice, undefined);
  const land = validateFields({ ...seed, propertyType: "Terreno" });
  assert.equal(land.bedrooms, undefined);
  assert.equal(land.pool, undefined);
  assert.equal(land.totalArea, 160);
  const farm = validateFields({ ...seed, propertyType: "Fazenda", floor: "7", condo: "Teste", well: true });
  assert.equal(farm.well, true);
  assert.equal(farm.floor, undefined);
  assert.equal(farm.condo, undefined);
  assert.throws(() => validateFields({ ...seed, phone: "1234" }), /WhatsApp/);
  assert.throws(() => validateFields({ ...seed, latitude: -15 }), /longitude/);
  assert.throws(() => validateFields({ ...seed, purpose: "locacao" }), /locação/);
  assert.throws(() => validateFields({ ...seed, rentPrice: 20, purpose: "venda_locacao", salePrice: -10 }), /venda/);
});

test("Recebimento transacional, mídia privada, isolamento, revisão e conversão idempotente", async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create schema extensions;
      create schema storage;
      create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
      create function auth.uid() returns uuid language sql stable as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
      create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,created_at timestamptz default now());
      create function storage.foldername(text) returns text[] language sql immutable as
        $$select (string_to_array($1,'/'))[1:cardinality(string_to_array($1,'/'))-1]$$;
      alter table storage.objects enable row level security;
      grant usage on schema public,auth,storage to anon,authenticated,service_role;
      grant select on storage.objects to anon,authenticated,service_role;
      create extension pgcrypto with schema extensions;
    `);
    for (const name of readdirSync("supabase/migrations").filter(name => name.endsWith(".sql")).sort()) {
      await db.exec(readFileSync(`supabase/migrations/${name}`, "utf8"));
    }
    const owner = randomUUID();
    const outsider = randomUUID();
    for (const uid of [owner, outsider]) await db.query(
      `insert into auth.users values ($1,$2,'{"public_signup":false,"full_name":"TESTE Captação"}')`, [uid, `${uid}@example.invalid`]
    );
    const org = (await db.query("select organization_id from profiles where id=$1", [owner])).rows[0].organization_id;
    async function as(role, user, query, args) {
      await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user || ""]);
      await db.exec(`set role ${role}`);
      try { return await db.query(query, args); }
      finally { await db.exec("reset role"); }
    }
    const id = randomUUID();
    const hashes = ["b".repeat(64), "a".repeat(64)];
    const paths = hashes.map(hash => `${org}/${id}/${hash}.jpg`);
    const args = [org, id, JSON.stringify(validateFields(seed)), hashes, false];
    const submit = "select submit_property_intake($1,$2,$3,$4,$5) as id";
    await assert.rejects(as("anon", null, submit, args), { code: "42501" });
    await assert.rejects(as("service_role", null, submit, args), /INTAKE_PHOTO_MISSING/);
    for (const path of paths) await db.query("insert into storage.objects(bucket_id,name) values('property-intake',$1)", [path]);
    assert.equal((await db.query("select count(*) as n from property_ad_requests")).rows[0].n, 0);
    assert.equal((await as("service_role", null, submit, args)).rows[0].id, id);
    assert.equal((await as("service_role", null, submit, args)).rows[0].id, id);
    assert.equal((await as("service_role", null, submit, [org, randomUUID(), ...args.slice(2)])).rows[0].id, id);
    const [intakeReport] = (await db.query("select * from intake_reports where request_id=$1", [id])).rows;
    assert.equal(intakeReport.original, true);
    assert.deepEqual(intakeReport.snapshot.photos, paths);
    assert.equal((await db.query("select count(*) n from intake_report_deliveries")).rows[0].n, 1);
    await assert.rejects(as("anon", null, "select id from intake_reports"), { code: "42501" });
    assert.equal((await as("authenticated", outsider, "select id from intake_reports")).rows.length, 0);
    const [claimedReport] = (await as("service_role", null, "select * from claim_intake_report($1)", [org])).rows;
    assert.equal(claimedReport.id, intakeReport.id);
    assert.equal((await as("service_role", null, "select * from claim_intake_report($1)", [org])).rows.length, 0);
    await db.query("update intake_reports set status='ready',pdf_bytes=18000 where id=$1", [claimedReport.id]);
    const [delivery] = (await as("service_role", null, "select * from claim_intake_delivery($1)", [org])).rows;
    assert.equal(delivery.attempts, 1);
    assert.equal((await as("service_role", null, "select * from claim_intake_delivery($1)", [org])).rows.length, 0);
    await as("service_role", null, "select finish_intake_delivery($1,$2,'retry')", [delivery.id,delivery.lease]);
    assert.equal((await as("service_role", null, "select * from claim_intake_delivery($1)", [org])).rows.length, 0);
    await db.query("update intake_report_deliveries set available_at=now() where id=$1", [delivery.id]);
    const [retry] = (await as("service_role", null, "select * from claim_intake_delivery($1)", [org])).rows;
    assert.equal(retry.id, delivery.id);
    assert.equal(retry.attempts, 2);
    await as("service_role", null, "select finish_intake_delivery($1,$2,'accepted','test-provider')", [retry.id,retry.lease]);
    const [accepted] = (await as("authenticated", owner,
      "select status,events from intake_report_deliveries where id=$1", [delivery.id])).rows;
    assert.equal(accepted.status, "sent");
    assert.deepEqual(accepted.events.map(event => event.result), ["attempt","retry","attempt","accepted"]);
    await assert.rejects(as("authenticated", outsider, "select manage_intake_report($1,'generate')", [id]), {code:"42501"});
    const queue = "select id,intake_status,intake_fields,intake_photos,intake_acquisition_id from property_ad_requests";
    await assert.rejects(as("anon", null, queue), { code: "42501" });
    assert.equal((await as("authenticated", outsider, queue)).rows.length, 0);
    const [entry] = (await as("authenticated", owner, queue)).rows;
    assert.deepEqual(entry.intake_photos, paths);
    assert.equal(entry.intake_fields.notes.length, 1200);
    const bucket = "select name from storage.objects where bucket_id='property-intake'";
    assert.equal((await as("anon", null, bucket)).rows.length, 0);
    assert.equal((await as("authenticated", outsider, bucket)).rows.length, 0);
    assert.equal((await as("authenticated", owner, bucket)).rows.length, 2);
    assert.equal((await as("authenticated", owner, "select id from crm_notifications where entity_id=$1", [id])).rows.length, 1);

    const review = "select review_property_intake($1,$2,$3,$4,$5) as result";
    const call = (version, action, fields = null, reason = null) => as("authenticated", owner, review, [id, version, action, fields, reason]);
    await assert.rejects(as("authenticated", outsider, review, [id, 0, "approved", null, null]), { code: "42501" });
    await assert.rejects(call(0, "convert"), /INTAKE_INVALID_TRANSITION/);
    await assert.rejects(as("authenticated", owner, "select convert_acquisition_to_property($1,$2)",
      [entry.intake_acquisition_id, '{"code":"VCI000001","slug":"test-blocked"}']), /INTAKE_APPROVAL_REQUIRED/);
    assert.equal((await call(0, "review")).rows[0].result.status, "review");
    assert.equal((await call(1, "information", null, "TESTE confirmar número")).rows[0].result.status, "information");
    await call(2, "edit", JSON.stringify({ ...seed, salePrice: 430000 }));
    const [revision] = (await as("authenticated", owner, "select manage_intake_report($1,'generate') id", [id])).rows;
    assert.notEqual(revision.id, intakeReport.id);
    assert.equal((await db.query("select snapshot from intake_reports where id=$1", [intakeReport.id])).rows[0].snapshot.fields.salePrice, 420000);
    assert.equal((await db.query("select snapshot from intake_reports where id=$1", [revision.id])).rows[0].snapshot.fields.salePrice, 430000);
    assert.equal((await db.query("select count(*) n from intake_report_deliveries")).rows[0].n, 1);
    await assert.rejects(call(1, "approved"), /INTAKE_CHANGED/);
    await call(3, "approved");
    await call(3, "approved");
    const conversion = (await call(4, "convert")).rows[0].result;
    assert.match(conversion.code, /^VCI\d{6}$/);
    assert.deepEqual((await call(4, "convert")).rows[0].result, conversion);
    const [property] = (await db.query("select id,is_published,status,price from properties where organization_id=$1", [org])).rows;
    assert.equal(property.status, "draft");
    assert.equal(property.is_published, false);
    assert.equal(Number(property.price), 430000);
    const media = (await db.query("select sort_order,is_cover,storage_path from property_media where property_id=$1 order by sort_order", [property.id])).rows;
    assert.deepEqual(media.map(item => item.storage_path), paths.map(path => `private-intake:${path}`));
    assert.deepEqual(media.map(item => item.is_cover), [true, false]);
    await assert.rejects(db.query("update properties set is_published=true,status='available' where id=$1", [property.id]), /INTAKE_PRIVATE_PHOTOS/);
    const orphan = `${org}/${randomUUID()}/${"c".repeat(64)}.jpg`;
    await db.query("update storage.objects set created_at=now()-interval '3 days'");
    await db.query("insert into storage.objects(bucket_id,name,created_at) values('property-intake',$1,now()-interval '3 days')", [orphan]);
    const expired = await as("service_role", null, "select intake_orphan_paths($1) as path", [org]);
    assert.deepEqual(expired.rows.map(row => row.path), [orphan]);
    assert.equal((await db.query("select count(*) as n from audit_events where entity_id=$1", [id])).rows[0].n, 5);
  } finally {
    await db.close();
  }
});
