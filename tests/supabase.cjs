// Optional integration test with @electric-sql/pglite. No remote data or credentials.
const { PGlite } = require('@electric-sql/pglite')
const { readFileSync } = require('node:fs')
const assert = require('node:assert/strict')
async function setup() {
  const db = new PGlite()
  await db.exec(`create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;
    grant usage on schema auth to authenticated;
    create publication supabase_realtime;
    insert into auth.users select ('00000000-0000-4000-8000-00000000000'||n)::uuid,
      n||'@example.org', '{"name":"Турист","role":"admin"}',now() from generate_series(1,3) n;`)
  const sql = readFileSync('supabase/migrations/202612170001_vysota.sql', 'utf8').replaceAll(
    'ADMIN_EMAIL',
    '3@example.org',
  )
  await db.exec(sql)
  await db.exec(sql)
  return db
}
module.exports = { setup }
if (require.main === module)
  (async () => {
    const db = await setup()
    const login = (n) =>
      db.exec(
        `reset role; set test.uid='00000000-0000-4000-8000-00000000000${n}'; set role authenticated;`,
      )
    const scalar = async (query, args = []) => Object.values((await db.query(query, args)).rows[0])[0]
    const stock = () => scalar('select stock from vysota_catalog where id=1')
    await db.exec('set role anon')
    assert.equal(await scalar('select count(*) from vysota_catalog'), 9)
    await assert.rejects(scalar('select count(*) from vysota_orders'))
    await login(1)
    const item = { id: 1, price: 8490, size: '', qty: 2 }
    const place = (items, legacy = null) =>
      scalar("select vysota_place($1,'00000000-0000-4000-8000-000000000005',$2)", [
        JSON.stringify(items),
        legacy && JSON.stringify(legacy),
      ])
    await assert.rejects(place([{ ...item, price: 3 }]))
    await assert.rejects(place([item, { ...item, qty: 19 }]))
    assert.equal(await stock(), 20)
    const id = await place([item])
    assert.equal(await place([item]), id)
    assert.equal(await stock(), 18)
    const legacy = { id: 7, status: 'В сборке', date: Date.now() }
    const old = await place([item], legacy)
    assert.equal(await place([item], legacy), old)
    assert.equal(await stock(), 18)
    await assert.rejects(db.exec("update vysota_orders set status='Выдан'"))
    await assert.rejects(db.exec('select vysota_goods(1,1000,25,5)'))
    await assert.rejects(db.exec(`select vysota_status(${id},'Отменён')`))
    await login(2)
    assert.equal(await scalar('select count(*) from vysota_orders'), 0)
    await login(3)
    assert.equal(await scalar('select count(*) from vysota_orders'), 2)
    await db.exec(`select vysota_status(${old},'Отменён'); select vysota_status(${id},'В сборке')`)
    assert.equal(await stock(), 18)
    await login(1)
    assert.equal(await scalar('select status from vysota_orders where id=$1', [id]), 'В сборке')
    await login(3)
    await db.exec(`select vysota_status(${id},'Отменён')`)
    await assert.rejects(db.exec(`select vysota_status(${id},'Отменён')`))
    assert.equal(await stock(), 20)
    await db.exec('select vysota_goods(1,1000,25,5)')
    assert.equal(await scalar('select price from vysota_catalog where id=1'), 750)
    assert.equal(await scalar('select total from vysota_orders where id=$1', [id]), 16980)
    console.log('OK: SQL, isolation, legacy import, idempotency, rollback, roles, prices and stock')
    await db.close()
  })().catch((e) => {
    console.error(e.message, e.position, e.where)
    process.exitCode = 1
  })
