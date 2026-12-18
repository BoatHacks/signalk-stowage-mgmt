const { httpError } = require('./itemService')
const { buildLocationSiteMap } = require('./sites')

const API_PROPERTY_NAME = 'signalk-stowage-mgmt.api.v1'
const API_VERSION = '1.0.0'

// In-process API for other plugins in the same server (issue #90), handed
// over with app.emitPropertyValue(API_PROPERTY_NAME, api). Each function
// returns the shape of the matching REST route and throws that route's
// error as an Error with statusCode. Writes go through the same service
// functions as the REST routes and take a final { caller } argument, stored
// in item_log.user_name.
function createApi (itemService) {
  const { db } = itemService

  function callerOf (options) {
    const caller = options && options.caller
    if (typeof caller !== 'string' || !caller.trim()) throw httpError(400, 'caller required')
    return caller
  }

  return Object.freeze({
    version: API_VERSION,

    // GET /items?q=&site=
    searchItems (query) {
      return itemService.searchItems(query || {})
    },

    // GET /items/:id
    getItem (id) {
      return itemService.getItem(id)
    },

    // GET /items/:id for each id, in the order given. Unknown ids are left out.
    getItems (ids) {
      if (!Array.isArray(ids)) throw httpError(400, 'ids must be an array')
      const items = ids.map(id => itemService.findItem(id)).filter(Boolean)
      return itemService.withDetails(items)
    },

    // POST /items. fields as the REST body, plus transient.
    createItem (fields, options) {
      return itemService.createItem(fields, callerOf(options))
    },

    // PATCH /items/:id { actual_quantity, note } when placementId is null,
    // PATCH /items/:id/placements/:placementId { quantity, note } otherwise.
    setQuantity (itemId, placementId, quantity, note, options) {
      const caller = callerOf(options)
      if (placementId == null) {
        if (quantity == null) throw httpError(400, 'actual_quantity must be a non-negative integer')
        return itemService.updateItem(itemId, { actual_quantity: quantity, note }, caller)
      }
      return itemService.setPlacementQuantity(itemId, placementId, { quantity, note }, caller)
    },

    // PATCH /items/:id { expires_at }. null clears the date.
    setExpiry (itemId, expiresAt, options) {
      return itemService.updateItem(itemId, { expires_at: expiresAt ?? null }, callerOf(options))
    },

    // PATCH /items/:id/move { location_id }. null means no location.
    moveItem (itemId, locationId, options) {
      callerOf(options)
      return itemService.moveItem(itemId, locationId)
    },

    // DELETE /items/:id
    deleteItem (itemId, options) {
      itemService.deleteItem(itemId, callerOf(options))
    },

    // GET /locations?site=
    listLocations (query) {
      const { site } = query || {}
      const siteOf = buildLocationSiteMap(db())
      let rows = db().prepare('SELECT * FROM locations ORDER BY name').all()
        .map(row => Object.assign({}, row, { site_id: siteOf.get(row.id) || null }))
      if (site) rows = rows.filter(row => row.site_id === site)
      return rows
    },

    // GET /sites
    listSites () {
      return db().prepare('SELECT * FROM sites ORDER BY is_vessel DESC, name').all()
    }
  })
}

module.exports = { createApi, API_PROPERTY_NAME, API_VERSION }
