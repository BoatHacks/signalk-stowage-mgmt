const { randomUUID } = require('crypto')
const { runInTransaction } = require('./tx')
const { logItemEvent } = require('./itemLog')
const { deleteItemAttachments } = require('./attachmentsStore')
const { buildItemSiteQuantities } = require('./sites')

// An error a route sends to the client as { error: message } with
// statusCode, and the in-process API (plugin/api.js) throws as is.
function httpError (statusCode, message) {
  return Object.assign(new Error(message), { statusCode, expose: true })
}

// A target is a non-negative whole number, or null for none.
function parseTarget (value) {
  if (value == null || value === '') return null
  const n = Number(value)
  if (typeof value === 'boolean' || !Number.isInteger(n) || n < 0) {
    throw httpError(400, 'target_quantity must be a non-negative integer')
  }
  return n
}

// A date is a real calendar day as YYYY-MM-DD, or null for none.
function parseDate (value, field) {
  if (value == null || value === '') return null
  const valid = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value)
  if (!valid) throw httpError(400, `${field} must be a date as YYYY-MM-DD`)
  return value
}

// Item reads and the item writes shared by the REST routes in
// routes/items.js and the in-process API in api.js (issue #90). Each write
// takes the name to store in item_log.user_name: the Signal K user for a
// REST call, the caller name for an API call.
function createItemService (getDb, getDataDir, recomputeStockAlerts) {
  function db () {
    const instance = getDb()
    if (!instance) throw Object.assign(new Error('database not ready'), { statusCode: 503 })
    return instance
  }

  // Attaches a `categories` array (each { id, name }) to one or more item rows.
  function withCategories (itemOrItems) {
    const items = Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems]
    if (items.length === 0) return itemOrItems
    const placeholders = items.map(() => '?').join(',')
    const rows = db().prepare(`
      SELECT ic.item_id as item_id, c.id as id, c.name as name
      FROM item_categories ic
      JOIN categories c ON c.id = ic.category_id
      WHERE ic.item_id IN (${placeholders})
      ORDER BY c.name
    `).all(...items.map(i => i.id))
    const byItem = new Map()
    for (const row of rows) {
      if (!byItem.has(row.item_id)) byItem.set(row.item_id, [])
      byItem.get(row.item_id).push({ id: row.id, name: row.name })
    }
    for (const item of items) item.categories = byItem.get(item.id) || []
    return itemOrItems
  }

  // Attaches a `placements` array to one or more item rows — empty for a
  // normal (unsplit) item, or one entry per location its stock is split
  // across ({ id, location_id, location_name, quantity }).
  function withPlacements (itemOrItems) {
    const items = Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems]
    if (items.length === 0) return itemOrItems
    const placeholders = items.map(() => '?').join(',')
    const rows = db().prepare(`
      SELECT p.id as id, p.item_id as item_id, p.location_id as location_id,
             l.name as location_name, p.quantity as quantity
      FROM item_placements p
      LEFT JOIN locations l ON l.id = p.location_id
      WHERE p.item_id IN (${placeholders})
      ORDER BY l.name
    `).all(...items.map(i => i.id))
    const byItem = new Map()
    for (const row of rows) {
      if (!byItem.has(row.item_id)) byItem.set(row.item_id, [])
      byItem.get(row.item_id).push({
        id: row.id, location_id: row.location_id, location_name: row.location_name, quantity: row.quantity
      })
    }
    for (const item of items) item.placements = byItem.get(item.id) || []
    return itemOrItems
  }

  // Attaches `site_quantities` ([{ site_id, quantity }], how much of the
  // item sits in each site) and `site_targets` ([{ site_id, target_quantity }],
  // the optional per-site restock targets) to one or more item rows.
  function withSites (itemOrItems) {
    const items = Array.isArray(itemOrItems) ? itemOrItems : [itemOrItems]
    if (items.length === 0) return itemOrItems
    const quantities = buildItemSiteQuantities(db())
    const targetsByItem = new Map()
    for (const row of db().prepare('SELECT item_id, site_id, target_quantity FROM item_site_targets').all()) {
      if (!targetsByItem.has(row.item_id)) targetsByItem.set(row.item_id, [])
      targetsByItem.get(row.item_id).push({ site_id: row.site_id, target_quantity: row.target_quantity })
    }
    for (const item of items) {
      item.site_quantities = Array.from((quantities.get(item.id) || new Map()).entries())
        .map(([siteId, quantity]) => ({ site_id: siteId, quantity }))
      item.site_targets = targetsByItem.get(item.id) || []
    }
    return itemOrItems
  }

  function withDetails (itemOrItems) {
    return withSites(withPlacements(withCategories(itemOrItems)))
  }

  function findItem (id) {
    return db().prepare('SELECT * FROM items WHERE id = ?').get(id)
  }

  function requireItem (id) {
    const item = findItem(id)
    if (!item) throw httpError(404, 'not found')
    return item
  }

  function getPlacements (itemId) {
    return db().prepare('SELECT * FROM item_placements WHERE item_id = ?').all(itemId)
  }

  function locationName (locationId) {
    if (!locationId) return null
    const loc = db().prepare('SELECT name FROM locations WHERE id = ?').get(locationId)
    return loc ? loc.name : null
  }

  // Clears an item's default_location_id if it no longer matches any of its
  // current placements — e.g. that placement was fully drained (quantity
  // set to 0), merged into a different location via a move, or the item
  // collapsed back to a single (plain, unsplit) location entirely. Rather
  // than trying to cleverly follow the default along through every kind of
  // placement change, this just falls back to "no default" and lets the
  // user re-set one — simpler and harder to get subtly wrong.
  function reconcileDefaultLocation (itemId) {
    const current = db().prepare('SELECT default_location_id FROM items WHERE id = ?').get(itemId)
    if (!current || !current.default_location_id) return
    const stillValid = getPlacements(itemId).some(p => p.location_id === current.default_location_id)
    if (!stillValid) {
      db().prepare('UPDATE items SET default_location_id = NULL WHERE id = ?').run(itemId)
    }
  }

  // If an item's placements have collapsed down to a single location (e.g.
  // after moving everything back together), fold that back into the item's
  // own location_id/actual_quantity and remove the now-redundant placement
  // rows, restoring the plain (unsplit) representation.
  function collapseIfSingleLocation (itemId) {
    const placements = getPlacements(itemId)
    if (placements.length !== 1) return
    const only = placements[0]
    db().prepare('UPDATE items SET location_id = ?, actual_quantity = ? WHERE id = ?')
      .run(only.location_id, only.quantity, itemId)
    db().prepare('DELETE FROM item_placements WHERE item_id = ?').run(itemId)
  }

  function detailsOf (id) {
    return withDetails(findItem(id))
  }

  // GET /items. q matches the name, site keeps items with stock in that site.
  function searchItems ({ q, site } = {}) {
    let items
    if (q) {
      items = db().prepare('SELECT * FROM items WHERE name LIKE ? ESCAPE \'\\\' ORDER BY name')
        .all('%' + String(q).replace(/[\\%_]/g, '\\$&') + '%')
    } else {
      items = db().prepare('SELECT * FROM items ORDER BY name').all()
    }
    if (site) {
      const quantities = buildItemSiteQuantities(db())
      items = items.filter(item => quantities.has(item.id) && quantities.get(item.id).has(site))
    }
    return withDetails(items)
  }

  // GET /items/:id
  function getItem (id) {
    return withDetails(requireItem(id))
  }

  // POST /items
  function createItem (body, userName) {
    const {
      name, actual_quantity: actualQuantity, target_quantity: targetQuantity, notes,
      location_id: locationId, category_ids: categoryIds, note, expires_at: expiresAt,
      acquired_date: acquiredDate, price_paid: pricePaid, unit, transient
    } = body || {}
    if (!name) throw httpError(400, 'name required')
    const parsedTarget = parseTarget(targetQuantity)
    const parsedExpiresAt = parseDate(expiresAt, 'expires_at')
    const parsedAcquiredDate = parseDate(acquiredDate, 'acquired_date')
    let startingQuantity = 1
    if (actualQuantity != null) {
      const parsedQuantity = parseInt(actualQuantity, 10)
      if (!Number.isInteger(parsedQuantity) || parsedQuantity < 0) {
        throw httpError(400, 'actual_quantity must be a non-negative integer')
      }
      startingQuantity = parsedQuantity || 1 // 0 keeps the existing "starts at 1" default
    }
    if (locationId) {
      const loc = db().prepare('SELECT id FROM locations WHERE id = ?').get(locationId)
      if (!loc) throw httpError(400, 'location_id does not exist')
    }
    let parsedPricePaid = null
    if (pricePaid != null) {
      parsedPricePaid = Number(pricePaid)
      if (!Number.isFinite(parsedPricePaid) || parsedPricePaid < 0) {
        throw httpError(400, 'price_paid must be a non-negative number')
      }
    }
    const ids = Array.isArray(categoryIds) ? categoryIds : []
    for (const catId of ids) {
      if (!db().prepare('SELECT id FROM categories WHERE id = ?').get(catId)) {
        throw httpError(400, `category_id ${catId} does not exist`)
      }
    }
    const id = randomUUID()
    runInTransaction(db(), () => {
      db().prepare(
        'INSERT INTO items (id, name, actual_quantity, target_quantity, notes, location_id, expires_at, acquired_date, price_paid, unit, transient) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, name, startingQuantity, parsedTarget, notes || null, locationId || null, parsedExpiresAt, parsedAcquiredDate, parsedPricePaid, unit || null, transient ? 1 : 0)
      const link = db().prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)')
      for (const catId of ids) link.run(id, catId)
      logItemEvent(db(), {
        itemId: id, itemName: name, event: 'created', oldValue: 0, newValue: startingQuantity, note,
        toLocationId: locationId || null, toLocationName: locationName(locationId), userName
      })
    })
    recomputeStockAlerts()
    return detailsOf(id)
  }

  // PATCH /items/:id. Only the keys present in body change.
  function updateItem (id, body, userName) {
    const item = requireItem(id)
    body = body || {}
    const { name, actual_quantity: actualQuantity, note } = body
    const hasTargetQuantity = Object.prototype.hasOwnProperty.call(body, 'target_quantity')
    const hasNotes = Object.prototype.hasOwnProperty.call(body, 'notes')
    const hasExpiresAt = Object.prototype.hasOwnProperty.call(body, 'expires_at')
    const hasDefaultLocationId = Object.prototype.hasOwnProperty.call(body, 'default_location_id')
    const hasAcquiredDate = Object.prototype.hasOwnProperty.call(body, 'acquired_date')
    const hasPricePaid = Object.prototype.hasOwnProperty.call(body, 'price_paid')
    const hasUnit = Object.prototype.hasOwnProperty.call(body, 'unit')
    const newTargetQuantity = hasTargetQuantity ? parseTarget(body.target_quantity) : null
    const newExpiresAt = hasExpiresAt ? parseDate(body.expires_at, 'expires_at') : null
    const newAcquiredDate = hasAcquiredDate ? parseDate(body.acquired_date, 'acquired_date') : null
    const newDefaultLocationId = hasDefaultLocationId ? (body.default_location_id || null) : null

    let parsedActualQuantity = null
    if (actualQuantity != null) {
      parsedActualQuantity = parseInt(actualQuantity, 10)
      if (!Number.isInteger(parsedActualQuantity) || parsedActualQuantity < 0) {
        throw httpError(400, 'actual_quantity must be a non-negative integer')
      }
    }

    let newPricePaid = null
    if (hasPricePaid && body.price_paid != null) {
      newPricePaid = Number(body.price_paid)
      if (!Number.isFinite(newPricePaid) || newPricePaid < 0) {
        throw httpError(400, 'price_paid must be a non-negative number')
      }
    }

    if (actualQuantity != null && getPlacements(item.id).length > 0) {
      throw httpError(400, 'this item is split across multiple locations — use POST /items/:id/split to change its quantity/allocation')
    }

    // Only meaningful for a split item, and only pointing at one of its
    // actual current placements — otherwise "the default location" would
    // reference stock that doesn't exist there.
    if (hasDefaultLocationId && newDefaultLocationId) {
      const placements = getPlacements(item.id)
      const matches = placements.some(p => p.location_id === newDefaultLocationId)
      if (!matches) {
        throw httpError(400, 'default_location_id must match one of this item\'s current placement locations')
      }
    }

    runInTransaction(db(), () => {
      db().prepare(
        `UPDATE items SET
          name = COALESCE(?, name),
          actual_quantity = COALESCE(?, actual_quantity),
          target_quantity = CASE WHEN ? = 1 THEN ? ELSE target_quantity END,
          notes = CASE WHEN ? = 1 THEN ? ELSE notes END,
          expires_at = CASE WHEN ? = 1 THEN ? ELSE expires_at END,
          default_location_id = CASE WHEN ? = 1 THEN ? ELSE default_location_id END,
          acquired_date = CASE WHEN ? = 1 THEN ? ELSE acquired_date END,
          price_paid = CASE WHEN ? = 1 THEN ? ELSE price_paid END,
          unit = CASE WHEN ? = 1 THEN ? ELSE unit END
         WHERE id = ?`
      ).run(
        name ?? null,
        parsedActualQuantity,
        hasTargetQuantity ? 1 : 0, newTargetQuantity,
        hasNotes ? 1 : 0, hasNotes ? (body.notes ?? null) : null,
        hasExpiresAt ? 1 : 0, newExpiresAt,
        hasDefaultLocationId ? 1 : 0, newDefaultLocationId,
        hasAcquiredDate ? 1 : 0, newAcquiredDate,
        hasPricePaid ? 1 : 0, newPricePaid,
        hasUnit ? 1 : 0, hasUnit ? (body.unit || null) : null,
        item.id
      )

      const logName = name || item.name
      if (parsedActualQuantity != null && parsedActualQuantity !== item.actual_quantity) {
        const delta = parsedActualQuantity - item.actual_quantity
        logItemEvent(db(), {
          itemId: item.id, itemName: logName, event: 'actual_quantity',
          oldValue: item.actual_quantity, newValue: parsedActualQuantity, note,
          toLocationId: delta > 0 ? item.location_id : null, toLocationName: delta > 0 ? locationName(item.location_id) : null,
          fromLocationId: delta < 0 ? item.location_id : null, fromLocationName: delta < 0 ? locationName(item.location_id) : null,
          userName
        })
      }
      if (hasTargetQuantity && newTargetQuantity !== item.target_quantity) {
        logItemEvent(db(), {
          itemId: item.id, itemName: logName, event: 'target_quantity',
          oldValue: item.target_quantity, newValue: newTargetQuantity, note, userName
        })
      }
      // expires_at changes are deliberately not logged to item_log.
    })

    // Unconditional: this can change actual_quantity, target_quantity, or
    // expires_at (the last isn't logged to item_log, see above, so it needs
    // its own trigger) — cheaper to always recompute than to track which of
    // those three actually changed.
    recomputeStockAlerts()
    return detailsOf(item.id)
  }

  // PATCH /items/:id/placements/:placementId. Sets one placement's quantity
  // directly — the split-item equivalent of updateItem's actual_quantity.
  // The item's overall actual_quantity is kept in sync (it's always the sum
  // of its placements) and the change is logged as an ordinary
  // 'actual_quantity' event, exactly like editing a normal item's quantity —
  // this is a real stock change (found/used more), not a reallocation
  // between locations, so it deliberately isn't a 'split' event. Setting a
  // placement to 0 removes it; if that leaves only one placement, the item
  // automatically reverts to the plain representation.
  function setPlacementQuantity (id, placementId, { quantity, note } = {}, userName) {
    const item = requireItem(id)
    const placement = db().prepare('SELECT * FROM item_placements WHERE id = ? AND item_id = ?').get(placementId, item.id)
    if (!placement) throw httpError(404, 'placement not found')
    const newQuantity = parseInt(quantity, 10)
    if (!Number.isInteger(newQuantity) || newQuantity < 0) {
      throw httpError(400, 'quantity must be a non-negative integer')
    }

    const oldTotal = item.actual_quantity
    const newTotal = oldTotal + (newQuantity - placement.quantity)

    runInTransaction(db(), () => {
      if (newQuantity === 0) {
        db().prepare('DELETE FROM item_placements WHERE id = ?').run(placement.id)
      } else {
        db().prepare('UPDATE item_placements SET quantity = ? WHERE id = ?').run(newQuantity, placement.id)
      }
      db().prepare('UPDATE items SET actual_quantity = ? WHERE id = ?').run(newTotal, item.id)
      collapseIfSingleLocation(item.id)
      reconcileDefaultLocation(item.id)
      if (newTotal !== oldTotal) {
        const delta = newTotal - oldTotal
        logItemEvent(db(), {
          itemId: item.id, itemName: item.name, event: 'actual_quantity', oldValue: oldTotal, newValue: newTotal, note,
          toLocationId: delta > 0 ? placement.location_id : null, toLocationName: delta > 0 ? locationName(placement.location_id) : null,
          fromLocationId: delta < 0 ? placement.location_id : null, fromLocationName: delta < 0 ? locationName(placement.location_id) : null,
          userName
        })
      }
    })

    recomputeStockAlerts()
    return detailsOf(item.id)
  }

  // PATCH /items/:id/move. Not logged.
  function moveItem (id, locationId) {
    const item = requireItem(id)
    if (getPlacements(item.id).length > 0) {
      throw httpError(400, 'this item is split across multiple locations — move a specific placement via PATCH /items/:id/placements/:placementId/move instead')
    }
    if (locationId) {
      const loc = db().prepare('SELECT id FROM locations WHERE id = ?').get(locationId)
      if (!loc) throw httpError(400, 'location_id does not exist')
    }
    db().prepare('UPDATE items SET location_id = ? WHERE id = ?').run(locationId || null, item.id)
    recomputeStockAlerts()
    return detailsOf(item.id)
  }

  // DELETE /items/:id
  function deleteItem (id, userName) {
    const item = requireItem(id)
    runInTransaction(db(), () => {
      const placements = getPlacements(item.id)
      const fromLocationId = placements.length ? null : item.location_id
      const fromLocationName = placements.length
        ? `Split (${placements.length} locations)`
        : locationName(item.location_id)
      logItemEvent(db(), {
        itemId: item.id, itemName: item.name, event: 'deleted',
        oldValue: item.actual_quantity, newValue: 0, note: null,
        fromLocationId, fromLocationName, userName
      })
      db().prepare('DELETE FROM items WHERE id = ?').run(item.id)
    })
    // item_attachments rows cascade automatically via the foreign key; the
    // files themselves live on disk and need a separate cleanup pass.
    deleteItemAttachments(getDataDir(), item.id)
    recomputeStockAlerts()
  }

  return {
    db,
    withPlacements,
    withDetails,
    findItem,
    getPlacements,
    locationName,
    reconcileDefaultLocation,
    collapseIfSingleLocation,
    searchItems,
    getItem,
    createItem,
    updateItem,
    setPlacementQuantity,
    moveItem,
    deleteItem
  }
}

module.exports = { createItemService, httpError }
