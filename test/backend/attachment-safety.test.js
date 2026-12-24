const { test } = require('node:test')
const assert = require('node:assert')
const { startTestServer } = require('../../test-helpers/server')

async function setup (t) {
  const s = await startTestServer()
  t.after(() => s.close())
  const item = await (await s.post('/items', { name: 'pump' })).json()
  const url = `/items/${item.id}/attachments`
  const upload = (body, headers) => s.postRaw(url, body, headers)
  return { s, url, upload }
}

test('attachments that can run script are sent as downloads', async (t) => {
  const { s, url, upload } = await setup(t)
  for (const [type, disposition] of [['text/html', 'attachment'], ['image/svg+xml', 'attachment'], ['application/pdf', 'inline'], ['image/png', 'inline']]) {
    const att = await (await upload('x', { 'Content-Type': type, 'X-Filename': 'f' })).json()
    const res = await s.get(`${url}/${att.id}`)
    assert.match(res.headers.get('content-disposition'), new RegExp('^' + disposition + ';'), type)
    assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff')
  }
})

test('a filename outside ASCII downloads with its real name', async (t) => {
  const { s, url, upload } = await setup(t)
  const name = 'Pumpe €\n.pdf'
  const att = await (await upload('x', { 'Content-Type': 'application/pdf', 'X-Filename': encodeURIComponent(name) })).json()
  const res = await s.get(`${url}/${att.id}`)
  assert.strictEqual(res.status, 200)
  assert.ok(res.headers.get('content-disposition').includes("filename*=UTF-8''" + encodeURIComponent(name)))
})

test('a JSON file keeps its bytes when its type is sent in X-Mime-Type', async (t) => {
  const { s, url, upload } = await setup(t)
  const att = await (await upload('{"a":1}', { 'Content-Type': 'application/octet-stream', 'X-Mime-Type': 'application/json' })).json()
  assert.strictEqual(att.mime_type, 'application/json')
  assert.strictEqual(att.size, 7)
  assert.strictEqual(await (await s.get(`${url}/${att.id}`)).text(), '{"a":1}')
})

test('an upload a body parser would consume is rejected', async (t) => {
  const { s, url, upload } = await setup(t)
  for (const type of ['application/json', 'application/x-www-form-urlencoded']) {
    const res = await upload('{"a":1}', { 'Content-Type': type })
    assert.strictEqual(res.status, 415, type)
  }
  assert.deepStrictEqual(await (await s.get(url)).json(), [])
})
