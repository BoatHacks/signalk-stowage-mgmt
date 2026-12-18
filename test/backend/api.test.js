const { test } = require('node:test')
const assert = require('node:assert/strict')
const { startTestServer } = require('../../test-helpers/server')

const CALLER = { caller: 'signalk-galley' }

// Boots the plugin with an emitPropertyValue that records every emitted
// value, and returns the API object from the last emit.
async function startWithApi (t, opts) {
  const emitted = []
  const server = await startTestServer(Object.assign({}, opts, {
    emitPropertyValue: (name, value) => emitted.push({ name, value })
  }))
  t.after(() => server.close())
  const api = emitted[emitted.length - 1].value
  return { server, api, emitted }
}

// node:sqlite rows have a null prototype; REST responses are parsed JSON.
const plain = (value) => JSON.parse(JSON.stringify(value))

function assertThrows (fn, statusCode, message) {
  assert.throws(fn, (err) => {
    assert.equal(err.statusCode, statusCode)
    assert.equal(err.message, message)
    return true
  })
}

test('api: emitted under signalk-stowage-mgmt.api.v1 on start, null on stop, again on restart', async (t) => {
  const { server, api, emitted } = await startWithApi(t)
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].name, 'signalk-stowage-mgmt.api.v1')
  assert.equal(api.version, '1.0.0')
  for (const fn of ['searchItems', 'getItem', 'getItems', 'createItem', 'setQuantity', 'setExpiry',
    'moveItem', 'deleteItem', 'listLocations', 'listSites']) {
    assert.equal(typeof api[fn], 'function', fn)
  }
  server.stopPlugin()
  assert.deepEqual(emitted[1], { name: 'signalk-stowage-mgmt.api.v1', value: null })
  server.startPlugin()
  assert.equal(emitted[2].value, api)
})

test('api: a call after stop throws database not ready', async (t) => {
  const { server, api } = await startWithApi(t)
  server.stopPlugin()
  assertThrows(() => api.searchItems(), 503, 'database not ready')
})

test('api: createItem stores transient and logs the caller as user_name', async (t) => {
  const { server, api } = await startWithApi(t)
  const item = api.createItem({ name: 'Tomatoes (opened)', actual_quantity: 1, transient: true }, CALLER)
  assert.equal(item.transient, 1)
  assert.deepEqual(item.placements, [])
  assert.ok(Array.isArray(item.site_quantities))

  const viaRest = await (await server.get(`/items/${item.id}`)).json()
  assert.deepEqual(viaRest, plain(item))

  const log = await (await server.get(`/item-log?item_id=${item.id}`)).json()
  assert.equal(log.length, 1)
  assert.equal(log[0].event, 'created')
  assert.equal(log[0].user_name, 'signalk-galley')
})

test('api: REST POST /items accepts transient; items default to 0', async (t) => {
  const { server } = await startWithApi(t)
  const ordinary = await (await server.post('/items', { name: 'Rice' })).json()
  assert.equal(ordinary.transient, 0)
  const flagged = await (await server.post('/items', { name: 'Stew (leftovers)', transient: true })).json()
  assert.equal(flagged.transient, 1)
})

test('api: writes without a caller throw caller required', async (t) => {
  const { api } = await startWithApi(t)
  const item = api.createItem({ name: 'Rice' }, CALLER)
  assertThrows(() => api.createItem({ name: 'Pasta' }), 400, 'caller required')
  assertThrows(() => api.setQuantity(item.id, null, 2, 'x', {}), 400, 'caller required')
  assertThrows(() => api.setExpiry(item.id, '2027-01-01', { caller: ' ' }), 400, 'caller required')
  assertThrows(() => api.moveItem(item.id, null), 400, 'caller required')
  assertThrows(() => api.deleteItem(item.id), 400, 'caller required')
})

test('api: errors carry the REST route message and status', async (t) => {
  const { api } = await startWithApi(t)
  assertThrows(() => api.getItem('nope'), 404, 'not found')
  assertThrows(() => api.createItem({}, CALLER), 400, 'name required')
  assertThrows(() => api.createItem({ name: 'X', location_id: 'nope' }, CALLER), 400, 'location_id does not exist')
  const item = api.createItem({ name: 'Rice' }, CALLER)
  assertThrows(() => api.setQuantity(item.id, null, -1, null, CALLER), 400, 'actual_quantity must be a non-negative integer')
  assertThrows(() => api.setQuantity(item.id, 'nope', 1, null, CALLER), 404, 'placement not found')
})

test('api: setQuantity on a plain item writes an absolute quantity, logged with note and caller', async (t) => {
  const { server, api } = await startWithApi(t)
  const item = api.createItem({ name: 'Rice', actual_quantity: 5 }, CALLER)
  const updated = api.setQuantity(item.id, null, 0, 'Risotto, plan Summer', CALLER)
  assert.equal(updated.actual_quantity, 0)
  const log = await (await server.get(`/item-log?item_id=${item.id}`)).json()
  const change = log.find(e => e.event === 'actual_quantity')
  assert.equal(change.old_value, 5)
  assert.equal(change.new_value, 0)
  assert.equal(change.note, 'Risotto, plan Summer')
  assert.equal(change.user_name, 'signalk-galley')
})

test('api: setQuantity on a split item needs a placement id', async (t) => {
  const { server, api } = await startWithApi(t)
  const a = await (await server.post('/locations', { name: 'Locker A', type: 'storage_space' })).json()
  const b = await (await server.post('/locations', { name: 'Locker B', type: 'storage_space' })).json()
  const item = api.createItem({ name: 'Tins', actual_quantity: 6, location_id: a.id }, CALLER)
  await server.post(`/items/${item.id}/split`, { from_location_id: a.id, to_location_id: b.id, quantity: 2 })

  assertThrows(() => api.setQuantity(item.id, null, 3, null, CALLER), 400,
    'this item is split across multiple locations — use POST /items/:id/split to change its quantity/allocation')

  const split = api.getItem(item.id)
  const atB = split.placements.find(p => p.location_id === b.id)
  const updated = api.setQuantity(item.id, atB.id, 1, null, CALLER)
  assert.equal(updated.actual_quantity, 5)
  assert.equal(updated.placements.find(p => p.location_id === b.id).quantity, 1)
})

test('api: setExpiry, moveItem and deleteItem', async (t) => {
  const { server, api } = await startWithApi(t)
  const loc = await (await server.post('/locations', { name: 'Fridge', type: 'storage_space' })).json()
  const item = api.createItem({ name: 'Milk (opened)', transient: true }, CALLER)

  assert.equal(api.setExpiry(item.id, '2027-01-05', CALLER).expires_at, '2027-01-05')
  assert.equal(api.setExpiry(item.id, null, CALLER).expires_at, null)
  assert.equal(api.moveItem(item.id, loc.id, CALLER).location_id, loc.id)

  assert.equal(api.deleteItem(item.id, CALLER), undefined)
  assertThrows(() => api.getItem(item.id), 404, 'not found')
  const log = await (await server.get(`/item-log?item_id=${item.id}`)).json()
  const deleted = log.find(e => e.event === 'deleted')
  assert.equal(deleted.user_name, 'signalk-galley')
})

test('api: searchItems, getItems, listLocations, listSites', async (t) => {
  const { server, api } = await startWithApi(t)
  const loc = await (await server.post('/locations', { name: 'Galley', type: 'storage_space' })).json()
  const rice = api.createItem({ name: 'Rice', location_id: loc.id }, CALLER)
  const beans = api.createItem({ name: 'Beans' }, CALLER)

  assert.deepEqual(api.searchItems({ q: 'ric' }).map(i => i.name), ['Rice'])
  assert.deepEqual(api.searchItems().map(i => i.name), ['Beans', 'Rice'])
  assert.deepEqual(api.getItems([rice.id, 'missing', beans.id]).map(i => i.name), ['Rice', 'Beans'])
  assert.deepEqual(api.getItems([]), [])

  const restLocations = await (await server.get('/locations')).json()
  assert.deepEqual(plain(api.listLocations()), restLocations)
  assert.ok(api.listLocations()[0].site_id)
  const restSites = await (await server.get('/sites')).json()
  assert.deepEqual(plain(api.listSites()), restSites)
  assert.deepEqual(api.searchItems({ site: restSites[0].id }).map(i => i.name), ['Beans', 'Rice'])
})

test('api: an item at quantity 0 without a target raises no stock alarm; with a target it does', async (t) => {
  const messages = []
  const { api } = await startWithApi(t, { handleMessage: (_id, delta) => messages.push(delta) })
  const stock = () => messages[messages.length - 1].updates[0].values.find(v => v.path === 'notifications.stowage.stock').value

  const opened = api.createItem({ name: 'Tomatoes (opened)', transient: true }, CALLER)
  api.setQuantity(opened.id, null, 0, null, CALLER)
  assert.doesNotMatch(stock().message, /out of stock/)
  assert.notEqual(stock().state, 'alarm')

  const rice = api.createItem({ name: 'Rice', target_quantity: 2 }, CALLER)
  api.setQuantity(rice.id, null, 0, null, CALLER)
  assert.equal(stock().state, 'alarm')
  assert.match(stock().message, /1 item out of stock \(Rice\)/)
})

test('api: transient survives export and import', async (t) => {
  const { server, api } = await startWithApi(t)
  const item = api.createItem({ name: 'Stew (prepped)', transient: true }, CALLER)
  const snapshot = await (await server.get('/export')).json()
  assert.equal(snapshot.items.find(i => i.id === item.id).transient, 1)

  await server.post('/items', { name: 'Other' })
  const res = await server.post('/import', snapshot)
  assert.equal(res.status, 200)
  assert.equal(api.getItem(item.id).transient, 1)
})
