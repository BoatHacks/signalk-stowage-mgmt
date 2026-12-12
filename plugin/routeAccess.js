// Access levels for the plugin's REST routes (issue #84). Signal K server
// treats every route a plugin registers on its router as admin-only unless
// the route is registered through router.access('readonly' | 'readwrite').
//
// GET routes default to readonly and all other methods to readwrite. The
// routes listed in ADMIN_ROUTES stay admin-only: deleting top-level records,
// site and floorplan configuration, and full export/import.
const ADMIN_ROUTES = new Set([
  'DELETE /items/:id',
  'DELETE /locations/:id',
  'PATCH /locations/:id/svg-mapping',
  'DELETE /categories/:id',
  'POST /floorplans',
  'DELETE /floorplans/:id',
  'POST /sites',
  'PATCH /sites/:id',
  'DELETE /sites/:id',
  'GET /export',
  'POST /import'
])

const METHODS = ['get', 'post', 'put', 'patch', 'delete']

function accessLevel (method, path) {
  const m = method.toUpperCase()
  if (ADMIN_ROUTES.has(m + ' ' + path)) return 'admin'
  return m === 'GET' ? 'readonly' : 'readwrite'
}

// Wraps the router passed to registerWithRouter so the route modules can keep
// calling router.get/post/... while each route is registered at its level.
// Servers older than the router.access() API get the plain router, where
// every route is admin-only as before.
function withRouteAccess (router) {
  const hasAccess = typeof router.access === 'function'
  const wrapped = {
    use (...args) {
      router.use(...args)
      return wrapped
    }
  }
  for (const method of METHODS) {
    wrapped[method] = (path, ...handlers) => {
      const level = accessLevel(method, path)
      if (hasAccess && level !== 'admin') {
        router.access(level)[method](path, ...handlers)
      } else {
        router[method](path, ...handlers)
      }
      return wrapped
    }
  }
  return wrapped
}

module.exports = { withRouteAccess, accessLevel, ADMIN_ROUTES }
