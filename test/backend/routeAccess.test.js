const test = require('node:test')
const assert = require('node:assert')
const express = require('express')

const pluginFactory = require('../../plugin/index.js')
const { ADMIN_ROUTES } = require('../../plugin/routeAccess.js')

// Mimics Signal K server's PluginRouter: routes registered through
// router.access(level) are recorded with that level, plain ones as admin.
function recordingRouter () {
  const router = express.Router()
  const levels = {}
  const plain = {}
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
    plain[m] = router[m].bind(router)
    router[m] = (path, ...handlers) => {
      levels[m.toUpperCase() + ' ' + path] = 'admin'
      return plain[m](path, ...handlers)
    }
  }
  router.access = (level) => {
    const registrar = {}
    for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
      registrar[m] = (path, ...handlers) => {
        levels[m.toUpperCase() + ' ' + path] = level
        plain[m](path, ...handlers)
        return registrar
      }
    }
    return registrar
  }
  return { router, levels }
}

function registeredLevels () {
  const plugin = pluginFactory({ debug: () => {}, error: () => {}, getDataDirPath: () => '/tmp' })
  const { router, levels } = recordingRouter()
  plugin.registerWithRouter(router)
  return levels
}

test('every ADMIN_ROUTES entry names a registered route', () => {
  const levels = registeredLevels()
  for (const route of ADMIN_ROUTES) {
    assert.strictEqual(levels[route], 'admin', route)
  }
})

test('viewing routes are readonly, routine edits readwrite', () => {
  const levels = registeredLevels()
  for (const route of [
    'GET /items', 'GET /items/:id', 'GET /locations', 'GET /floorplans',
    'GET /categories', 'GET /sites', 'GET /item-log', 'GET /webapp-config',
    'GET /items/:id/attachments/:attachmentId'
  ]) {
    assert.strictEqual(levels[route], 'readonly', route)
  }
  for (const route of [
    'POST /items', 'PATCH /items/:id', 'PATCH /items/:id/thumbnail',
    'POST /items/:id/attachments', 'PATCH /items/:id/move', 'POST /locations',
    'PATCH /locations/:id/move', 'POST /categories', 'DELETE /items/:id'
  ]) {
    assert.strictEqual(levels[route], 'readwrite', route)
  }
})

test('routes still work on a router without access()', async () => {
  const { startTestServer } = require('../../test-helpers/server.js')
  const srv = await startTestServer()
  try {
    const res = await srv.get('/items')
    assert.strictEqual(res.status, 200)
  } finally {
    await srv.close()
  }
})
