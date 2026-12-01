import proj4 from 'proj4'
import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'

type Position = [number, number]
type Polygon = Position[][]
type Geometry = { type: 'Polygon'; coordinates: Polygon }
  | { type: 'MultiPolygon'; coordinates: Polygon[] }

export interface Area {
  neighborhood_id: string
  district: string
  village: string
  neighborhood: string
  station_id: string | null
  station_candidates?: string | null
  station_name: string | null
  station_address: string | null
  alternate_indigenous_stations?: string | null
  shen_votes: number | null
  shen_pct: number | null
  chiang_votes: number | null
  chiang_pct: number | null
  valid_votes: number | null
  margin_pp: number | null
  status: string
  status_reason?: string | null
}

export interface Collection<P> {
  features: { properties: P; geometry: Geometry | null }[]
}

type District = Pick<Area, 'district'>
type View = '2d' | '3d'
type AreaPosition = { area: Area; x: number; y: number }
type ScaledGeometry = { geometry: THREE.BufferGeometry; z: Float32Array }

const projection = proj4('EPSG:4326',
  '+proj=tmerc +lat_0=0 +lon_0=121 +k=0.9999 +x_0=250000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs')
const origin: Position = [304500, 2777000]
const metersPerPoint = 60
const defaultMinZoom = .25
const neighborhoodFitZoom = 1 / 4
const touchRotationThreshold = THREE.MathUtils.degToRad(7)
const minimumTouchSpan = 24
const stops = {
  minus: new THREE.Color('#2576e9'),
  zero: new THREE.Color('#c4cad0'),
  plus: new THREE.Color('#16b986'),
  missing: new THREE.Color('#66778c'),
}

function polygons(geometry: Geometry | null) {
  if (geometry === null) return []
  return geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates
}

function rings(polygon: Polygon) {
  return polygon.map(ring => ring.slice(0, -1).map(position => {
    const [x, y] = projection.forward(position)
    return new THREE.Vector2(x - origin[0], y - origin[1])
  }))
}

function colorFor(margin: number | null, limit: number) {
  if (margin === null) return stops.missing.clone()
  const end = margin < 0 ? stops.minus : stops.plus
  return stops.zero.clone().lerp(end, Math.min(1, Math.abs(margin) / limit))
}

function ringEdges(ring: THREE.Vector2[], use: (a: THREE.Vector2, b: THREE.Vector2) => void) {
  ring.forEach((point, index) => use(point, ring[(index + 1) % ring.length]))
}

function scaleGeometry(geometry: THREE.BufferGeometry): ScaledGeometry {
  const position = geometry.getAttribute('position')
  const z = Float32Array.from({ length: position.count }, (_, index) => position.getZ(index))
  return { geometry, z }
}

function applyHeight({ geometry, z }: ScaledGeometry, factor: number) {
  const position = geometry.getAttribute('position')
  z.forEach((height, index) => position.setZ(index, height * factor))
  position.needsUpdate = true
  geometry.computeBoundingSphere()
}

function buildSurfaces(collection: Collection<Area>, limit: number) {
  const districts = new Map<string, {
    points: number[]; colors: number[]; triangles: number[]; outline: number[]; faces: Area[]
  }>()
  for (const { properties, geometry } of collection.features) {
    let district = districts.get(properties.district)
    if (!district) {
      district = { points: [], colors: [], triangles: [], outline: [], faces: [] }
      districts.set(properties.district, district)
    }
    const { points, colors, triangles, outline, faces } = district
    const z = Math.abs(properties.margin_pp ?? 0) * metersPerPoint
    const color = colorFor(properties.margin_pp, limit)
    const wall = color.clone().multiplyScalar(.51)

    for (const polygon of polygons(geometry)) {
      const projected = rings(polygon)
      const caps = THREE.ShapeUtils.triangulateShape(projected[0], projected.slice(1))
      const base = points.length / 3
      for (const point of projected.flat()) {
        points.push(point.x, point.y, z)
        colors.push(color.r, color.g, color.b)
      }
      for (const [a, b, c] of caps) {
        triangles.push(base + a, base + b, base + c)
        faces.push(properties)
      }
      for (const ring of projected) {
        ringEdges(ring, (a, b) => {
          outline.push(a.x, a.y, z, b.x, b.y, z)
          if (z === 0) return
          const side = points.length / 3
          points.push(a.x, a.y, 0, b.x, b.y, 0, b.x, b.y, z, a.x, a.y, z)
          for (let i = 0; i < 4; i++) colors.push(wall.r, wall.g, wall.b)
          triangles.push(side, side + 1, side + 2, side, side + 2, side + 3)
          faces.push(properties, properties)
        })
      }
    }
  }
  return districts
}

function line(positions: number[], color: number, opacity: number) {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false })
  return new THREE.LineSegments(geometry, material)
}

function touchAngle(touches: TouchList) {
  if (touches.length !== 2) return null
  const first = touches[0]
  const second = touches[1]
  const dx = second.clientX - first.clientX
  const dy = second.clientY - first.clientY
  if (Math.hypot(dx, dy) < minimumTouchSpan) return null
  const direction = first.identifier < second.identifier ? 1 : -1
  return Math.atan2(dy * direction, dx * direction)
}

export class ElectionMap {
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 500000)
  private readonly scene = new THREE.Scene()
  private readonly renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
  private readonly controls: OrbitControls
  private readonly groups = new Map<string, THREE.Group>()
  private readonly surfaces = new THREE.Group()
  private readonly meshes: THREE.Mesh[] = []
  private readonly scaled: ScaledGeometry[] = []
  private readonly districtBoundaries: THREE.LineSegments[] = []
  private readonly extent = new Map<string, THREE.Box3>()
  private readonly raycaster = new THREE.Raycaster()
  private view: View = '3d'
  private trackpadMode = false
  private district = ''
  private height = 1
  private frame = 0
  private viewWidth = 23000
  private viewHeight = 23000

  constructor(
    private readonly viewport: HTMLElement,
    private readonly north: HTMLElement,
    hover: (place: AreaPosition | null) => void,
    select: (area: Area) => void,
  ) {
    const canvas = this.renderer.domElement
    canvas.setAttribute('aria-label', '臺北市互動地圖')
    this.viewport.append(canvas)
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.camera.up.set(0, 0, 1)
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.maxPolarAngle = Math.PI * .48
    this.controls.minZoom = defaultMinZoom
    this.controls.maxZoom = 80
    this.controls.screenSpacePanning = true
    this.updateMouseDrag()
    this.controls.addEventListener('change', () => this.requestRender())
    this.scene.add(this.surfaces)

    this.bindTouchRotation(canvas)
    let start: { id: number; position: Position } | null = null
    let hoverFrame = 0
    canvas.addEventListener('wheel', event => {
      // Trackpad pinches arrive as Ctrl+wheel and use OrbitControls' zoom handling.
      if (this.view === '2d' || !this.trackpadMode || event.ctrlKey) return
      event.preventDefault()
      event.stopImmediatePropagation()
      cancelAnimationFrame(hoverFrame)
      hover(null)
      const mode = event.deltaMode
      const xUnit = mode === WheelEvent.DOM_DELTA_LINE ? 16 : mode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientWidth : 1
      const yUnit = mode === WheelEvent.DOM_DELTA_LINE ? 16 : mode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight : 1
      this.controls.pan(-event.deltaX * xUnit, -event.deltaY * yUnit)
    }, { capture: true, passive: false })
    canvas.addEventListener('pointerdown', event => {
      start = event.isPrimary && event.button === 0
        ? { id: event.pointerId, position: [event.clientX, event.clientY] }
        : null
      hover(null)
    })
    canvas.addEventListener('pointerup', event => {
      if (start?.id === event.pointerId && event.button === 0 &&
          Math.hypot(event.clientX - start.position[0], event.clientY - start.position[1]) < 5) {
        const place = this.pick(event)
        if (place) select(place.area)
      }
      start = null
    })
    canvas.addEventListener('pointermove', event => {
      if (event.buttons || event.pointerType === 'touch') return
      cancelAnimationFrame(hoverFrame)
      hoverFrame = requestAnimationFrame(() => hover(this.pick(event)))
    })
    canvas.addEventListener('pointercancel', () => { start = null })
    canvas.addEventListener('pointerleave', () => {
      cancelAnimationFrame(hoverFrame)
      hover(null)
    })
    new ResizeObserver(() => {
      this.resize()
      this.requestRender()
    }).observe(viewport)
  }

  private bindTouchRotation(canvas: HTMLCanvasElement) {
    let previousAngle: number | null = null
    let rotating = false

    const reset = (event: TouchEvent) => {
      previousAngle = this.view === '3d' ? touchAngle(event.targetTouches) : null
      rotating = false
    }
    for (const type of ['touchstart', 'touchend', 'touchcancel'] as const) {
      canvas.addEventListener(type, reset, { passive: true })
    }

    canvas.addEventListener('touchmove', event => {
      const angle = this.view === '3d' ? touchAngle(event.targetTouches) : null
      if (angle === null || previousAngle === null) {
        previousAngle = angle
        rotating = false
        return
      }

      // OrbitControls already handles the midpoint and span for pan and zoom.
      const delta = THREE.MathUtils.euclideanModulo(angle - previousAngle + Math.PI, 2 * Math.PI) - Math.PI
      const threshold = rotating ? 0 : touchRotationThreshold
      if (Math.abs(delta) <= threshold) return
      previousAngle = angle
      rotating = true
      this.controls.rotateLeft(Math.sign(delta) * threshold - delta)
    }, { passive: true })
  }

  setDistrictBoundaries(collection: Collection<District>) {
    const positions = new Map<string, number[]>()
    for (const { geometry, properties } of collection.features) {
      const district = properties.district
      const list = positions.get(district) ?? []
      positions.set(district, list)
      for (const polygon of polygons(geometry)) {
        for (const ring of rings(polygon)) {
          ringEdges(ring, (a, b) => list.push(a.x, a.y, 1, b.x, b.y, 1))
        }
      }
    }
    for (const [district, positionsInDistrict] of positions) {
      const layer = line(positionsInDistrict, 0xc0d4eb, .9)
      layer.renderOrder = 1
      this.groupFor(district).add(layer)
      this.districtBoundaries.push(layer)
      layer.geometry.computeBoundingBox()
      this.extent.set(district, layer.geometry.boundingBox!.clone())
    }
    this.requestRender()
  }

  setAreas(collection: Collection<Area>, limit: number) {
    this.meshes.length = 0
    this.scaled.length = 0
    this.surfaces.traverse(object => {
      if (object instanceof THREE.Mesh || object instanceof THREE.LineSegments) {
        object.geometry.dispose()
        object.material.dispose()
      }
    })
    this.surfaces.clear()
    for (const [district, geometry] of buildSurfaces(collection, limit)) {
      const group = new THREE.Group()
      group.name = district
      const surface = new THREE.BufferGeometry()
      surface.setAttribute('position', new THREE.Float32BufferAttribute(geometry.points, 3))
      surface.setAttribute('color', new THREE.Float32BufferAttribute(geometry.colors, 3))
      surface.setIndex(geometry.triangles)
      const material = new THREE.MeshBasicMaterial({
        vertexColors: true, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
      })
      const mesh = new THREE.Mesh(surface, material)
      mesh.userData.faces = geometry.faces
      const outline = line(geometry.outline, 0x142338, .58)
      outline.renderOrder = 2
      group.add(mesh, outline)
      this.surfaces.add(group)
      this.meshes.push(mesh)
      this.scaled.push(scaleGeometry(surface), scaleGeometry(outline.geometry))
    }
    this.setHeight(this.height)
    this.applyFilter()
  }

  setDistrict(district: string) {
    this.district = district
    this.applyFilter()
    this.fit()
  }

  setHeight(height: number) {
    this.height = height
    const scale = this.view === '2d' ? 0 : height
    for (const geometry of this.scaled) applyHeight(geometry, scale)
    this.requestRender()
  }

  setTrackpadMode(enabled: boolean) {
    this.trackpadMode = enabled
    this.updateMouseDrag()
  }

  setView(view: View) {
    if (this.view === view) return
    this.view = view
    this.setHeight(this.height)
    this.controls.enableRotate = view === '3d'
    this.controls.touches.ONE = view === '2d' ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE
    this.updateMouseDrag()
    this.fit()
  }

  fit(focus: Geometry | null = null) {
    const coordinates = polygons(focus).flatMap(polygon => rings(polygon).flat())
    const focusPositions = coordinates.length
      ? new THREE.Float32BufferAttribute(coordinates.flatMap(({ x, y }) => [x, y, 0]), 3)
      : null
    const box = new THREE.Box3()
    if (focusPositions) {
      box.setFromBufferAttribute(focusPositions)
    } else {
      for (const [district, extent] of this.extent) {
        if (!this.district || this.district === district) box.union(extent)
      }
    }
    if (box.isEmpty()) return
    const center = box.getCenter(new THREE.Vector3()).setZ(0)
    this.controls.minZoom = defaultMinZoom
    this.camera.zoom = focusPositions ? neighborhoodFitZoom : 1
    const offset = this.view === '2d'
      ? new THREE.Vector3(0, -.001, 52000)
      : new THREE.Vector3(10500, -20200, 30700)
    this.camera.position.copy(center).add(offset)
    this.controls.target.copy(center)
    this.controls.update()
    this.camera.updateMatrixWorld()
    const outlines = this.districtBoundaries
      .filter(layer => layer.parent?.visible)
      .map(layer => layer.geometry.getAttribute('position'))
    const fitted = this.measureOutlines(focusPositions ? [focusPositions] : outlines)
    this.viewWidth = fitted.width
    this.viewHeight = fitted.height
    if (focusPositions && outlines.length) {
      const overview = this.measureOutlines(outlines)
      // Leave room for the full visible map even when the camera starts centered on one neighborhood.
      this.controls.minZoom = Math.min(defaultMinZoom, fitted.width / overview.width, fitted.height / overview.height)
    }
    this.resize()
    this.requestRender()
  }

  private measureOutlines(outlines: (THREE.BufferAttribute | THREE.InterleavedBufferAttribute)[]) {
    const extent = new THREE.Box3()
    const point = new THREE.Vector3()
    for (const positions of outlines) {
      for (let index = 0; index < positions.count; index++) {
        point.fromBufferAttribute(positions, index).applyMatrix4(this.camera.matrixWorldInverse)
        extent.expandByPoint(point)
      }
    }
    return {
      width: 2.27 * Math.max(Math.abs(extent.min.x), Math.abs(extent.max.x)),
      height: 2.27 * Math.max(Math.abs(extent.min.y), Math.abs(extent.max.y)),
    }
  }

  private groupFor(district: string) {
    let group = this.groups.get(district)
    if (!group) {
      group = new THREE.Group()
      this.groups.set(district, group)
      this.scene.add(group)
    }
    return group
  }

  private applyFilter() {
    for (const [district, group] of this.groups) {
      group.visible = !this.district || this.district === district
    }
    for (const group of this.surfaces.children) {
      group.visible = !this.district || this.district === group.name
    }
    this.requestRender()
  }

  private updateMouseDrag() {
    const canRotate = this.view === '3d'
    this.controls.mouseButtons.LEFT = canRotate && this.trackpadMode ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN
    this.controls.mouseButtons.RIGHT = canRotate && !this.trackpadMode ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN
  }

  private resize() {
    const { clientWidth, clientHeight } = this.viewport
    const ratio = Math.max(1, clientWidth) / Math.max(1, clientHeight)
    const half = Math.max(this.viewHeight, this.viewWidth / ratio) / 2
    this.camera.left = -half * ratio
    this.camera.right = half * ratio
    this.camera.top = half
    this.camera.bottom = -half
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(clientWidth, clientHeight, false)
  }

  private requestRender() {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.renderer.render(this.scene, this.camera)
      const center = this.controls.target.clone().project(this.camera)
      const north = this.controls.target.clone().add(new THREE.Vector3(0, 100, 0)).project(this.camera)
      const dx = (north.x - center.x) * this.viewport.clientWidth
      const dy = (north.y - center.y) * this.viewport.clientHeight
      this.north.style.transform = `rotate(${Math.atan2(dx, dy)}rad)`
    })
  }

  private pick(event: PointerEvent): AreaPosition | null {
    const { left, top, width, height } = this.viewport.getBoundingClientRect()
    const x = event.clientX - left
    const y = event.clientY - top
    const point = new THREE.Vector2(x / width * 2 - 1, 1 - y / height * 2)
    this.raycaster.setFromCamera(point, this.camera)
    const [hit] = this.raycaster.intersectObjects(this.meshes.filter(mesh => mesh.parent?.visible), false)
    if (hit?.faceIndex == null) return null
    return { area: hit.object.userData.faces[hit.faceIndex], x, y }
  }
}
