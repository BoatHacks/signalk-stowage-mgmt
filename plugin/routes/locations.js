const { randomUUID } = require('crypto')
const { buildLocationSiteMap, getLocationSiteId, getVesselSiteId } = require('../sites')

module.exports = function registerLocationRoutes (router, getDb, recomputeStockAlerts) {
  function db () {
    const instance = getDb()
    if (!instance) throw Object.assign(new Error('database not ready'), { statusCode: 503 })
    return instance
  }

  // Every location is returned with its effective site_id (its root's),
  // not just the roots' stored one, so clients can filter without walking
  // the tree. ?site=<id> restricts the list to that site.
  function withSite (rows) {
    const siteOf = buildLocationSiteMap(db())
    return rows.map(row => Object.assign({}, row, { site_id: siteOf.get(row.id) || null }))
  }

  function getLocation (id) {
    return withSite([db().prepare('SELECT * FROM locations WHERE id = ?').get(id)])[0]
  }

  router.get('/locations', (req, res) => {
    const { site } = req.query || {}
    let rows = withSite(db().prepare('SELECT * FROM locations ORDER BY name').all())
    if (site) rows = rows.filter(row => row.site_id === site)
    res.json(rows)
  })

  router.post('/locations', (req, res) => {
    const { name, type, parent_id: parentId, site_id: siteId } = req.body || {}
    if (!name || !['storage_space', 'container'].includes(type)) {
      return res.status(400).json({ error: 'name and a valid type (storage_space|container) are required' })
    }
    if (parentId) {
      const parent = db().prepare('SELECT id FROM locations WHERE id = ?').get(parentId)
      if (!parent) return res.status(400).json({ error: 'parent_id does not exist' })
    }
    if (parentId && siteId) {
      return res.status(400).json({ error: 'site_id is only accepted for top-level locations; a child location belongs to its parent\'s site' })
    }
    if (siteId && !db().prepare('SELECT id FROM sites WHERE id = ?').get(siteId)) {
      return res.status(400).json({ error: 'site_id does not exist' })
    }
    const id = randomUUID()
    // A top-level location without an explicit site goes to the vessel
    // site, so API clients written before sites existed keep working.
    const rootSiteId = parentId ? null : (siteId || getVesselSiteId(db()))
    db().prepare('INSERT INTO locations (id, name, type, parent_id, site_id) VALUES (?, ?, ?, ?, ?)')
      .run(id, name, type, parentId || null, rootSiteId)
    res.status(201).json(getLocation(id))
  })

  router.patch('/locations/:id', (req, res) => {
    const loc = db().prepare('SELECT * FROM locations WHERE id = ?').get(req.params.id)
    if (!loc) return res.status(404).json({ error: 'not found' })
    const { name } = req.body || {}
    if (name) db().prepare('UPDATE locations SET name = ? WHERE id = ?').run(name, loc.id)
    res.json(getLocation(loc.id))
  })

  // Re-parent a container under another container or storage space,
  // or re-home a storage space (parent_id may be null to make it top-level,
  // in which case site_id picks its site and defaults to the one it was in).
  // Moving under a parent in another site moves the whole subtree there.
  router.patch('/locations/:id/move', (req, res) => {
    const { parent_id: parentId, site_id: siteId } = req.body || {}
    const loc = db().prepare('SELECT * FROM locations WHERE id = ?').get(req.params.id)
    if (!loc) return res.status(404).json({ error: 'not found' })
    // Moving a storage space changes the hierarchy, so it needs an admin
    // (#87). req.skPrincipal is unset when server security is off.
    if (loc.type === 'storage_space' && req.skPrincipal && req.skPrincipal.permissions !== 'admin') {
      return res.status(403).json({ error: 'moving a storage space requires admin access' })
    }

    if (parentId) {
      const parent = db().prepare('SELECT * FROM locations WHERE id = ?').get(parentId)
      if (!parent) return res.status(400).json({ error: 'parent_id does not exist' })
      if (parentId === loc.id) return res.status(400).json({ error: 'a location cannot be its own parent' })

      // Walk up from the proposed parent to make sure we never loop back to `loc`.
      let cursor = parent
      while (cursor) {
        if (cursor.id === loc.id) return res.status(400).json({ error: 'move would create a cycle' })
        cursor = cursor.parent_id ? db().prepare('SELECT * FROM locations WHERE id = ?').get(cursor.parent_id) : null
      }
    }
    if (parentId && siteId) {
      return res.status(400).json({ error: 'site_id is only accepted when parent_id is null' })
    }
    if (siteId && !db().prepare('SELECT id FROM sites WHERE id = ?').get(siteId)) {
      return res.status(400).json({ error: 'site_id does not exist' })
    }
    const newSiteId = parentId ? null : (siteId || getLocationSiteId(db(), loc.id) || getVesselSiteId(db()))
    db().prepare('UPDATE locations SET parent_id = ?, site_id = ? WHERE id = ?').run(parentId || null, newSiteId, loc.id)
    recomputeStockAlerts()
    res.json(getLocation(loc.id))
  })

  // Assign or clear which SVG element (on which floorplan) represents this storage space.
  router.patch('/locations/:id/svg-mapping', (req, res) => {
    const { floorplan_id: floorplanId, svg_element_id: svgElementId } = req.body || {}
    const loc = db().prepare('SELECT * FROM locations WHERE id = ?').get(req.params.id)
    if (!loc) return res.status(404).json({ error: 'not found' })
    if (loc.type !== 'storage_space') {
      return res.status(400).json({ error: 'only storage_space locations can be mapped to an SVG area' })
    }
    if (floorplanId) {
      const fp = db().prepare('SELECT id FROM floorplans WHERE id = ?').get(floorplanId)
      if (!fp) return res.status(400).json({ error: 'floorplan_id does not exist' })
    }
    db().prepare('UPDATE locations SET floorplan_id = ?, svg_element_id = ? WHERE id = ?')
      .run(floorplanId || null, svgElementId || null, loc.id)
    res.json(getLocation(loc.id))
  })

  router.delete('/locations/:id', (req, res) => {
    const loc = db().prepare('SELECT * FROM locations WHERE id = ?').get(req.params.id)
    if (!loc) return res.status(404).json({ error: 'not found' })
    const childLocations = db().prepare('SELECT COUNT(*) c FROM locations WHERE parent_id = ?').get(loc.id)
    const childItems = db().prepare('SELECT COUNT(*) c FROM items WHERE location_id = ?').get(loc.id)
    const childPlacements = db().prepare('SELECT COUNT(*) c FROM item_placements WHERE location_id = ?').get(loc.id)
    if (childLocations.c > 0 || childItems.c > 0 || childPlacements.c > 0) {
      return res.status(400).json({ error: 'location is not empty; move or delete its contents first' })
    }
    db().prepare('DELETE FROM locations WHERE id = ?').run(loc.id)
    res.status(204).end()
  })
}
