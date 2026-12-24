const { test } = require('node:test')
const assert = require('node:assert')
const { startTestServer } = require('../../test-helpers/server')

async function setup (t, opts) {
  const s = await startTestServer(opts)
  t.after(() => s.close())
  const post = async (url, body) => (await s.post(url, body)).json()
  const loc = (name) => post('/locations', { name, type: 'storage_space' })
  const get = async (url) => (await s.get(url)).json()
  return { s, post, loc, get }
}

// An item split between two locations, the second one its default.
async function splitItem ({ s, post, loc }) {
  const a = await loc('A')
  const b = await loc('B')
  const item = await post('/items', { name: 'filter', actual_quantity: 4, location_id: a.id })
  await s.post(`/items/${item.id}/split`, { from_location_id: a.id, to_location_id: b.id, quantity: 1 })
  await s.patch(`/items/${item.id}`, { default_location_id: b.id })
  return { a, b, item }
}

test('a replace import keeps attachments and the default location', async (t) => {
  const ctx = await setup(t)
  const { b, item } = await splitItem(ctx)
  const url = `/items/${item.id}/attachments`
  const att = await (await ctx.s.postRaw(url, 'manual', { 'Content-Type': 'text/plain' })).json()

  assert.strictEqual((await ctx.s.post('/import', await ctx.get('/export'))).status, 200)

  assert.deepStrictEqual((await ctx.get(url)).map(a => a.id), [att.id])
  assert.strictEqual(await (await ctx.s.get(`${url}/${att.id}`)).text(), 'manual')
  assert.strictEqual((await ctx.get(`/items/${item.id}`)).default_location_id, b.id)
})

test('a merge import carries the default location to the copy', async (t) => {
  const ctx = await setup(t)
  const { item } = await splitItem(ctx)
  const snapshot = await ctx.get('/export')
  await ctx.s.post('/import', { ...snapshot, mode: 'merge' })

  const copy = (await ctx.get('/items')).find(i => i.id !== item.id)
  assert.ok(copy.placements.some(p => p.location_id === copy.default_location_id))
})

test('an import republishes the stock notifications', async (t) => {
  let published = 0
  const ctx = await setup(t, { handleMessage: () => { published++ } })
  const before = published
  await ctx.s.post('/import', { schema_version: 1, categories: [], locations: [], items: [] })
  assert.strictEqual(published, before + 1)
})

test('a location holding part of a split item cannot be deleted', async (t) => {
  const ctx = await setup(t)
  const { b } = await splitItem(ctx)
  assert.strictEqual((await ctx.s.delete(`/locations/${b.id}`)).status, 400)
})

test('target quantity and dates are validated', async (t) => {
  const ctx = await setup(t)
  const item = await ctx.post('/items', { name: 'rope' })
  for (const body of [{ target_quantity: 'abc' }, { target_quantity: -1 }, { target_quantity: 1.5 }, { expires_at: 'soon' }, { expires_at: '2027-02-30' }, { acquired_date: '1.2.2027' }]) {
    assert.strictEqual((await ctx.s.patch(`/items/${item.id}`, body)).status, 400, JSON.stringify(body))
    assert.strictEqual((await ctx.s.post('/items', { name: 'x', ...body })).status, 400, JSON.stringify(body))
  }
  const ok = await (await ctx.s.patch(`/items/${item.id}`, { target_quantity: '3', expires_at: '2028-02-29', acquired_date: '' })).json()
  assert.deepStrictEqual([ok.target_quantity, ok.expires_at, ok.acquired_date], [3, '2028-02-29', null])
})
