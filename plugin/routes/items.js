const { randomUUID } = require('crypto')
const { runInTransaction } = require('../tx')
const { logSplitEvent } = require('../itemLog')
const { createItemService } = require('../itemService')

module.exports = function registerItemRoutes (router, getDb, getDataDir, recomputeStockAlerts, itemService) {
  const service = itemService || createItemService(getDb, getDataDir, recomputeStockAlerts)
  const {
    db, withPlacements, withDetails, getPlacements,
    reconcileDefaultLocation, collapseIfSingleLocation
  } = service

  function getItemOr404 (id, res) {
    const item = service.findItem(id)
    if (!item) {
      res.status(404).json({ error: 'not found' })
      return null
    }
    return item
  }

  // Runs a service call and sends its httpError as { error } with its
  // status; any other error goes on to the router's error handler.
  function sendErrors (handler) {
    return (req, res) => {
      try {
        handler(req, res)
      } catch (err) {
        if (!err.expose) throw err
        res.status(err.statusCode).json({ error: err.message })
      }
    }
  }

  // The logged-in user, per Signal K's own security convention
  // (req.skPrincipal.identifier — set by signalk-server's auth middleware
  // when security is enabled and the request is authenticated). Null for a
  // security-disabled deployment or an unauthenticated request, which is
  // the common case this plugin is designed for (see ARCHITECTURE.md §6).
  function userNameFrom (req) {
    return (req.skPrincipal && req.skPrincipal.identifier) || null
  }

  router.get('/items', (req, res) => {
    res.json(service.searchItems(req.query || {}))
  })

  router.get('/items/:id', sendErrors((req, res) => {
    res.json(service.getItem(req.params.id))
  }))

  router.post('/items', sendErrors((req, res) => {
    res.status(201).json(service.createItem(req.body, userNameFrom(req)))
  }))

  router.patch('/items/:id', sendErrors((req, res) => {
    res.json(service.updateItem(req.params.id, req.body, userNameFrom(req)))
  }))

  // Sets or clears an item's thumbnail. Body: { thumbnail } — a data URI
  // string, or null/omitted to remove the thumbnail entirely.
  // Sets an item's restock target for one site, overriding the item-level
  // target_quantity for that site's stock alerts. Body: { target_quantity }.
  router.put('/items/:id/site-targets/:siteId', (req, res) => {
    const item = getItemOr404(req.params.id, res)
    if (!item) return
    if (!db().prepare('SELECT id FROM sites WHERE id = ?').get(req.params.siteId)) {
      return res.status(404).json({ error: 'site not found' })
    }
    const target = parseInt((req.body || {}).target_quantity, 10)
    if (!Number.isInteger(target) || target < 0) {
      return res.status(400).json({ error: 'target_quantity must be a non-negative integer' })
    }
    db().prepare(
      `INSERT INTO item_site_targets (item_id, site_id, target_quantity) VALUES (?, ?, ?)
       ON CONFLICT (item_id, site_id) DO UPDATE SET target_quantity = excluded.target_quantity`
    ).run(item.id, req.params.siteId, target)
    recomputeStockAlerts()
    res.json(withDetails(db().prepare('SELECT * FROM items WHERE id = ?').get(item.id)))
  })

  router.delete('/items/:id/site-targets/:siteId', (req, res) => {
    const item = getItemOr404(req.params.id, res)
    if (!item) return
    db().prepare('DELETE FROM item_site_targets WHERE item_id = ? AND site_id = ?').run(item.id, req.params.siteId)
    recomputeStockAlerts()
    res.json(withDetails(db().prepare('SELECT * FROM items WHERE id = ?').get(item.id)))
  })

  router.patch('/items/:id/thumbnail', (req, res) => {
    const item = getItemOr404(req.params.id, res)
    if (!item) return
    const { thumbnail } = req.body || {}
    if (thumbnail && typeof thumbnail !== 'string') {
      return res.status(400).json({ error: 'thumbnail must be a string (data URI) or null' })
    }
    db().prepare('UPDATE items SET thumbnail = ? WHERE id = ?').run(thumbnail || null, item.id)
    res.json(withDetails(db().prepare('SELECT * FROM items WHERE id = ?').get(item.id)))
  })

  // Add one category to an item. Body: { category_id }
  router.post('/items/:id/categories', (req, res) => {
    const item = getItemOr404(req.params.id, res)
    if (!item) return
    const { category_id: categoryId } = req.body || {}
    const cat = categoryId && db().prepare('SELECT * FROM categories WHERE id = ?').get(categoryId)
    if (!cat) return res.status(400).json({ error: 'category_id does not exist' })
    db().prepare('INSERT OR IGNORE INTO item_categories (item_id, category_id) VALUES (?, ?)').run(item.id, cat.id)
    res.status(201).json(withDetails(db().prepare('SELECT * FROM items WHERE id = ?').get(item.id)))
  })

  // Remove one category from an item.
  router.delete('/items/:id/categories/:categoryId', (req, res) => {
    const item = getItemOr404(req.params.id, res)
    if (!item) return
    db().prepare('DELETE FROM item_categories WHERE item_id = ? AND category_id = ?').run(item.id, req.params.categoryId)
    res.json(withDetails(db().prepare('SELECT * FROM items WHERE id = ?').get(item.id)))
  })

  router.patch('/items/:id/move', sendErrors((req, res) => {
    res.json(service.moveItem(req.params.id, (req.body || {}).location_id))
  }))

  // Moves one placement of a split item to a different location. Silent
  // (not logged), same as an ordinary item move — only the act of splitting
  // itself is logged, not subsequently relocating a placement.
  router.patch('/items/:id/placements/:placementId/move', (req, res) => {
    const { location_id: locationId } = req.body || {}
    const item = getItemOr404(req.params.id, res)
    if (!item) return
    const placement = db().prepare('SELECT * FROM item_placements WHERE id = ? AND item_id = ?').get(req.params.placementId, item.id)
    if (!placement) return res.status(404).json({ error: 'placement not found' })
    if (locationId) {
      const loc = db().prepare('SELECT id FROM locations WHERE id = ?').get(locationId)
      if (!loc) return res.status(400).json({ error: 'location_id does not exist' })
    }
    if ((locationId || null) === placement.location_id) {
      return res.json(withDetails(db().prepare('SELECT * FROM items WHERE id = ?').get(item.id)))
    }
    runInTransaction(db(), () => {
      // Merge into an existing placement at the destination, if there is one.
      const existing = db().prepare(
        'SELECT * FROM item_placements WHERE item_id = ? AND location_id IS ? AND id != ?'
      ).get(item.id, locationId || null, placement.id)
      if (existing) {
        db().prepare('UPDATE item_placements SET quantity = quantity + ? WHERE id = ?').run(placement.quantity, existing.id)
        db().prepare('DELETE FROM item_placements WHERE id = ?').run(placement.id)
      } else {
        db().prepare('UPDATE item_placements SET location_id = ? WHERE id = ?').run(locationId || null, placement.id)
      }
      collapseIfSingleLocation(item.id)
      reconcileDefaultLocation(item.id)
    })
    recomputeStockAlerts()
    res.json(withDetails(db().prepare('SELECT * FROM items WHERE id = ?').get(item.id)))
  })

  // Sets one placement's quantity; see setPlacementQuantity in itemService.js.
  router.patch('/items/:id/placements/:placementId', sendErrors((req, res) => {
    res.json(service.setPlacementQuantity(req.params.id, req.params.placementId, req.body, userNameFrom(req)))
  }))

  router.get('/items/:id/placements', (req, res) => {
    const item = getItemOr404(req.params.id, res)
    if (!item) return
    res.json(withPlacements(item).placements)
  })

  // Moves `quantity` units of an item from one location to another,
  // splitting it across locations if it wasn't already. from/to may be
  // null ("no location"). This is the only way to change quantity or
  // location for an item once it has placements.
  router.post('/items/:id/split', (req, res) => {
    const item = getItemOr404(req.params.id, res)
    if (!item) return
    const { from_location_id: fromLocationId, to_location_id: toLocationId, quantity, note } = req.body || {}

    const qty = parseInt(quantity, 10)
    if (!Number.isInteger(qty) || qty <= 0) {
      return res.status(400).json({ error: 'quantity must be a positive integer' })
    }
    if ((fromLocationId || null) === (toLocationId || null)) {
      return res.status(400).json({ error: 'from_location_id and to_location_id must be different' })
    }
    for (const locId of [fromLocationId, toLocationId]) {
      if (locId && !db().prepare('SELECT id FROM locations WHERE id = ?').get(locId)) {
        return res.status(400).json({ error: `location_id ${locId} does not exist` })
      }
    }

    const placements = getPlacements(item.id)
    let sourceQuantity
    let sourcePlacementId = null
    if (placements.length === 0) {
      // Not split yet — the only valid source is the item's current location.
      if ((fromLocationId || null) !== (item.location_id || null)) {
        return res.status(400).json({ error: 'from_location_id does not match where this item currently is' })
      }
      sourceQuantity = item.actual_quantity
    } else {
      const sourcePlacement = placements.find(p => (p.location_id || null) === (fromLocationId || null))
      if (!sourcePlacement) return res.status(400).json({ error: 'no stock of this item at from_location_id' })
      sourceQuantity = sourcePlacement.quantity
      sourcePlacementId = sourcePlacement.id
    }
    if (qty > sourceQuantity) {
      return res.status(400).json({ error: `only ${sourceQuantity} available at from_location_id` })
    }

    runInTransaction(db(), () => {
      if (placements.length === 0) {
        // First split: materialize placements for the remainder (if any)
        // and the destination, then detach the item's own location_id.
        const remaining = sourceQuantity - qty
        if (remaining > 0) {
          db().prepare('INSERT INTO item_placements (id, item_id, location_id, quantity) VALUES (?, ?, ?, ?)')
            .run(randomUUID(), item.id, item.location_id || null, remaining)
        }
        db().prepare('INSERT INTO item_placements (id, item_id, location_id, quantity) VALUES (?, ?, ?, ?)')
          .run(randomUUID(), item.id, toLocationId || null, qty)
        db().prepare('UPDATE items SET location_id = NULL WHERE id = ?').run(item.id)
      } else {
        if (qty === sourceQuantity) {
          db().prepare('DELETE FROM item_placements WHERE id = ?').run(sourcePlacementId)
        } else {
          db().prepare('UPDATE item_placements SET quantity = quantity - ? WHERE id = ?').run(qty, sourcePlacementId)
        }
        const destPlacement = db().prepare(
          'SELECT * FROM item_placements WHERE item_id = ? AND location_id IS ?'
        ).get(item.id, toLocationId || null)
        if (destPlacement) {
          db().prepare('UPDATE item_placements SET quantity = quantity + ? WHERE id = ?').run(qty, destPlacement.id)
        } else {
          db().prepare('INSERT INTO item_placements (id, item_id, location_id, quantity) VALUES (?, ?, ?, ?)')
            .run(randomUUID(), item.id, toLocationId || null, qty)
        }
      }

      collapseIfSingleLocation(item.id)
      reconcileDefaultLocation(item.id)

      const nameOf = (locId) => locId ? (db().prepare('SELECT name FROM locations WHERE id = ?').get(locId) || {}).name || null : null
      logSplitEvent(db(), {
        itemId: item.id, itemName: item.name,
        fromLocationId: fromLocationId || null, fromLocationName: nameOf(fromLocationId),
        toLocationId: toLocationId || null, toLocationName: nameOf(toLocationId),
        quantity: qty, note, userName: userNameFrom(req)
      })
    })

    recomputeStockAlerts()
    res.json(withDetails(db().prepare('SELECT * FROM items WHERE id = ?').get(item.id)))
  })

  router.delete('/items/:id', sendErrors((req, res) => {
    service.deleteItem(req.params.id, userNameFrom(req))
    res.status(204).end()
  }))

  // Walks the location chain upward from the item until it finds a storage
  // space that has been mapped to an SVG area, so the frontend knows which
  // element to blink. Works no matter how many containers the item is nested in.
  // Walks the location chain upward from a starting location until it finds
  // a storage space that's been mapped to an SVG area. Shared by the plain
  // and split-item locate logic below.
  function locateFrom (locationId) {
    const path = []
    let cursor = locationId ? db().prepare('SELECT * FROM locations WHERE id = ?').get(locationId) : null
    while (cursor) {
      path.push({ id: cursor.id, name: cursor.name, type: cursor.type })
      if (cursor.type === 'storage_space' && cursor.floorplan_id && cursor.svg_element_id) {
        return {
          path: path.slice().reverse(),
          floorplan_id: cursor.floorplan_id,
          svg_element_id: cursor.svg_element_id,
          storage_space: { id: cursor.id, name: cursor.name }
        }
      }
      cursor = cursor.parent_id ? db().prepare('SELECT * FROM locations WHERE id = ?').get(cursor.parent_id) : null
    }
    return { path: path.reverse() }
  }

  router.get('/items/:id/locate', (req, res) => {
    const item = getItemOr404(req.params.id, res)
    if (!item) return
    const placements = getPlacements(item.id)

    if (placements.length > 0) {
      // Split item: locate every placement independently (skipping ones
      // with no location at all) — the frontend blinks every match found.
      const matches = placements
        .filter(p => p.location_id)
        .map(p => {
          const result = locateFrom(p.location_id)
          return result.floorplan_id ? Object.assign({ placement_id: p.id, quantity: p.quantity }, result) : null
        })
        .filter(Boolean)
      if (!matches.length) {
        return res.status(404).json({ error: 'no mapped storage space found for any placement of this split item' })
      }
      return res.json({ item_id: item.id, split: true, matches })
    }

    if (!item.location_id) return res.status(404).json({ error: 'item has no location set' })
    const result = locateFrom(item.location_id)
    if (!result.floorplan_id) {
      return res.status(404).json({ error: 'no mapped storage space found in this item\'s location chain', path: result.path })
    }
    res.json(Object.assign({ item_id: item.id }, result))
  })
}
