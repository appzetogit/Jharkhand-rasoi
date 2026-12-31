// Real-time 3D burger for the landing page scroll story.
// Everything is modelled in code, so there are no model or video files to download.
// The burger's own units: the bun has a radius of 1 and its base sits at y = 0.
import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { ImprovedNoise } from 'three/examples/jsm/math/ImprovedNoise.js'
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { clamp, lerp, seg, easeInOut, easeOut, smooth } from './timeline'

const perlin = new ImprovedNoise()
const noise = (x, y, z) => perlin.noise(x + 31.7, y + 11.3, z + 53.1)
const TAU = Math.PI * 2

// Small seeded generator, so the burger looks the same on every visit
function random(seed) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const color = (hex) => new THREE.Color(hex)

function paint(geometry, pick) {
  const p = geometry.attributes.position
  const out = new Float32Array(p.count * 3)
  const c = new THREE.Color()
  for (let i = 0; i < p.count; i++) {
    pick(c, p.getX(i), p.getY(i), p.getZ(i), i)
    c.toArray(out, i * 3)
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(out, 3))
  return geometry
}

const food = (options) => new THREE.MeshPhysicalMaterial({ vertexColors: true, ...options })

// A grid of rings around the y axis. place(v, angle) returns [radius, height].
function polarGeometry(rings, segments, place) {
  const position = new Float32Array((rings + 1) * segments * 3)
  const index = []
  for (let r = 0; r <= rings; r++) {
    for (let a = 0; a < segments; a++) {
      const i = r * segments + a
      if (r < rings) {
        const next = r * segments + ((a + 1) % segments)
        index.push(i, next, i + segments, next, next + segments, i + segments)
      }
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3))
  geometry.setIndex(index)
  const update = (fn) => {
    for (let r = 0; r <= rings; r++) {
      for (let a = 0; a < segments; a++) {
        const angle = (a / segments) * TAU
        const [radius, height] = fn(r / rings, angle)
        const i = (r * segments + a) * 3
        position[i] = Math.cos(angle) * radius
        position[i + 1] = height
        position[i + 2] = Math.sin(angle) * radius
      }
    }
    geometry.attributes.position.needsUpdate = true
    geometry.computeVertexNormals()
  }
  if (place) update(place)
  return { geometry, update }
}

/* ---------- ingredients ---------- */

function lathe(points, segments = 96) {
  const curve = new THREE.CatmullRomCurve3(points.map(([x, y]) => new THREE.Vector3(x, y, 0)), false, 'centripetal')
  const profile = curve.getPoints(64).map((p) => new THREE.Vector2(Math.max(0, p.x), p.y))
  return new THREE.LatheGeometry(profile, segments)
}

function wobble(geometry, amount, frequency) {
  const p = geometry.attributes.position
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    const k = 1 + amount * noise(x * frequency, y * frequency, z * frequency)
    p.setXYZ(i, x * k, y * (1 + (k - 1) * 0.6), z * k)
  }
  const merged = mergeVertices(new THREE.BufferGeometry()
    .setAttribute('position', p)
    .setIndex(geometry.index))
  merged.computeVertexNormals()
  return merged
}

function makeBase() {
  const geometry = wobble(
    lathe([[0, 0], [0.5, 0], [0.84, 0.01], [0.97, 0.08], [1.01, 0.19], [0.98, 0.3], [0.92, 0.35], [0.6, 0.36], [0, 0.36]]),
    0.03, 2.2,
  )
  const crust = color('#a9540f'), pale = color('#dd9c48'), toast = color('#8f4c18')
  paint(geometry, (c, x, y, z) => {
    const n = noise(x * 5, y * 5, z * 5) * 0.5 + 0.5
    const r = Math.hypot(x, z)
    if (y > 0.335 && r < 0.95) c.copy(pale).lerp(toast, clamp(n * 1.2 - 0.1))
    else c.copy(crust).lerp(pale, clamp(smooth(seg(y, 0.12, 0.33)) * 0.85 + (n - 0.5) * 0.25))
  })
  return new THREE.Mesh(geometry, food({ roughness: 0.55, clearcoat: 0.15, clearcoatRoughness: 0.5 }))
}

const domeAt = (a) => [1.05 * Math.pow(Math.cos(a), 0.72), 0.12 + 0.58 * Math.pow(Math.sin(a), 0.92)]

function makeCrown() {
  const points = [[0, 0.02], [0.6, 0.01], [0.9, 0.0], [1.01, 0.05]]
  for (let i = 0; i <= 12; i++) points.push(domeAt((i / 12) * Math.PI * 0.4999))
  const geometry = wobble(lathe(points, 128), 0.025, 1.7)
  const deep = color('#94400a'), gold = color('#c86f1e'), pale = color('#e6ab5c')
  paint(geometry, (c, x, y, z) => {
    const n = noise(x * 3, y * 3, z * 3) + 0.4 * noise(x * 14, y * 14, z * 14)
    c.copy(pale).lerp(gold, smooth(seg(y, 0.03, 0.2))).lerp(deep, clamp(smooth(seg(y, 0.16, 0.62)) * 0.8 + n * 0.3))
  })
  const crown = new THREE.Group()
  crown.add(new THREE.Mesh(geometry, food({ roughness: 0.42, clearcoat: 0.55, clearcoatRoughness: 0.32 })))

  const rand = random(7), count = 170
  const seedGeometry = new THREE.SphereGeometry(1, 10, 8)
  const seeds = new THREE.InstancedMesh(seedGeometry, new THREE.MeshPhysicalMaterial({ roughness: 0.45, clearcoat: 0.3 }), count)
  const dummy = new THREE.Object3D(), up = new THREE.Vector3(0, 1, 0), normal = new THREE.Vector3(), spin = new THREE.Quaternion()
  for (let i = 0; i < count; i++) {
    // Even spread over the dome, thinning out towards the edge
    const a = Math.asin(1 - 0.78 * ((i + 0.5) / count)), angle = i * 2.39996 + (rand() - 0.5) * 0.7
    const [r, y] = domeAt(a), [r2, y2] = domeAt(Math.min(a + 0.02, Math.PI / 2 - 0.0001)), [r1, y1] = domeAt(a - 0.02)
    normal.set((y2 - y1) * Math.cos(angle), r1 - r2, (y2 - y1) * Math.sin(angle)).normalize()
    const x = Math.cos(angle) * r, z = Math.sin(angle) * r
    const k = 1 + 0.025 * noise(x * 1.7, y * 1.7, z * 1.7)
    dummy.position.set(x * k, y * (1 + (k - 1) * 0.6), z * k)
    dummy.quaternion.setFromUnitVectors(up, normal).multiply(spin.setFromAxisAngle(up, rand() * TAU))
    const size = 0.85 + rand() * 0.35
    dummy.scale.set(0.02 * size, 0.013 * size, 0.034 * size)
    dummy.updateMatrix()
    seeds.setMatrixAt(i, dummy.matrix)
    seeds.setColorAt(i, color('#fbe9c4').lerp(color('#e2b878'), rand() * 0.6))
  }
  crown.add(seeds)
  return crown
}

function makePattyGeometry(detail) {
  const source = new THREE.IcosahedronGeometry(1, detail)
  source.deleteAttribute('uv')
  source.deleteAttribute('normal')
  const geometry = mergeVertices(source, 1e-4)
  const p = geometry.attributes.position
  const shade = new Float32Array(p.count)
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i)
    const r = Math.hypot(x, z)
    const k = Math.pow(r ** 3.2 + Math.abs(y) ** 3.2, -1 / 3.2)
    x *= k * 1.08; y *= k * 0.155; z *= k * 1.08
    // Crumbly mince: soft lumps with ridged cracks between them
    const lump = noise(x * 4.5, y * 6, z * 4.5)
    const crack = 1 - Math.abs(noise(x * 9 + 5, y * 11, z * 9)) * 2
    const grain = noise(x * 24, y * 24, z * 24)
    const edge = smooth(seg(Math.hypot(x, z), 0.6, 1.05))
    const push = (0.075 * lump - 0.075 * crack * crack + 0.028 * grain) * lerp(0.45, 1, edge)
    const out = 1 + push + 0.03
    p.setXYZ(i, x * out, y + push * 0.35 * Math.sign(y), z * out)
    shade[i] = clamp(0.62 + lump * 0.55 - crack * crack * 0.5 + grain * 0.55)
  }
  geometry.computeVertexNormals()
  const dark = color('#1d0b05'), mid = color('#5f2a12'), light = color('#a2592c')
  return paint(geometry, (c, x, y, z, i) => {
    const t = shade[i]
    if (t < 0.5) c.copy(dark).lerp(mid, t * 2)
    else c.copy(mid).lerp(light, t * 2 - 1)
  })
}

function makeCheeseGeometry() {
  const half = 1.09, thickness = 0.04, bend = 0.09
  const geometry = new THREE.BoxGeometry(2, 1, 2, 56, 1, 56)
  const p = geometry.attributes.position
  for (let i = 0; i < p.count; i++) {
    const u = p.getX(i), w = p.getZ(i), d = p.getY(i) > 0 ? thickness : 0
    const corner = Math.abs(u * w)
    const x = u * half * (1 - 0.07 * corner), z = w * half * (1 - 0.07 * corner)
    const r = Math.hypot(x, z) || 1e-5, angle = Math.atan2(z, x)
    const rim = 1.12 + 0.03 * noise(Math.cos(angle) * 2, 3, Math.sin(angle) * 2)
    const over = Math.max(0, r - rim), a = Math.min(over / bend, Math.PI / 2)
    const down = Math.max(0, over - bend * Math.PI / 2) * 1.12
    const radius = Math.min(r, rim) + bend * Math.sin(a) + d * Math.sin(a) - down * 0.05
    const y = -bend * (1 - Math.cos(a)) - down + d * Math.cos(a) + 0.012 * noise(x * 2.5, 9, z * 2.5)
    p.setXYZ(i, Math.cos(angle) * radius, y, Math.sin(angle) * radius)
  }
  geometry.computeVertexNormals()
  return geometry
}

function makeLettuce(seed) {
  const { geometry } = polarGeometry(30, 300, (v, angle) => {
    const cx = Math.cos(angle), cz = Math.sin(angle)
    const reach = 1.2 + 0.11 * noise(cx * 2.4 + seed, seed, cz * 2.4) + 0.05 * noise(cx * 9, seed, cz * 9)
    const r = 0.05 + v * reach
    const frill = smooth(seg(v, 0.58, 1))
    const wave = Math.sin(angle * 17 + 5 * noise(cx * 2, seed, cz * 2)) * 0.085
      + Math.sin(angle * 41 + 7 * noise(cx * 3, seed + 4, cz * 3)) * 0.05 * frill
    const crumple = 0.035 * noise(cx * r * 6, seed, cz * r * 6)
    return [r - frill * 0.05 * Math.sin(angle * 29 + seed), wave * frill + crumple - 0.13 * frill * frill * (0.6 + noise(cx * 1.6, seed + 9, cz * 1.6))]
  })
  const heart = color('#dbe8a0'), leaf = color('#6fa81f'), edge = color('#3c7a10')
  paint(geometry, (c, x, y, z) => {
    const r = Math.hypot(x, z), angle = Math.atan2(z, x)
    const vein = Math.pow(Math.abs(Math.sin(angle * 9 + noise(x * 3, seed, z * 3) * 2)), 14)
    c.copy(heart).lerp(leaf, smooth(seg(r, 0.45, 0.98))).lerp(edge, smooth(seg(r, 0.98, 1.3)) * 0.7)
    c.lerp(heart, vein * 0.35 + clamp(noise(x * 11, seed, z * 11)) * 0.2)
  })
  return new THREE.Mesh(geometry, food({ side: THREE.DoubleSide, roughness: 0.45, clearcoat: 0.25, clearcoatRoughness: 0.4, emissive: color('#2c4a08'), emissiveIntensity: 0.35 }))
}

function makeOnionGeometry(radius) {
  const geometry = new THREE.TorusGeometry(radius, 0.05, 16, 96)
  geometry.rotateX(Math.PI / 2)
  const p = geometry.attributes.position
  for (let i = 0; i < p.count; i++) {
    const angle = Math.atan2(p.getZ(i), p.getX(i)), k = 1 + 0.035 * Math.sin(angle * 2 + radius * 9)
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * 0.95 + 0.015 * Math.sin(angle * 3), p.getZ(i) / k)
  }
  geometry.computeVertexNormals()
  const skin = color('#7d1453'), flesh = color('#f6e6f0'), blush = color('#d694bd')
  return paint(geometry, (c, x, y, z) => {
    const across = (Math.hypot(x, z) - radius) / 0.05
    c.copy(flesh).lerp(blush, smooth(seg(across, -0.2, 0.45)) * 0.7).lerp(skin, smooth(seg(across, 0.45, 0.8)))
  })
}

function makePickleGeometry() {
  const R = 0.37, H = 0.042
  const geometry = polarGeometry(34, 72).geometry
  const p = geometry.attributes.position
  // Top face, rounded rim and bottom face in one skin
  for (let ring = 0; ring <= 34; ring++) {
    for (let a = 0; a < 72; a++) {
      const angle = (a / 72) * TAU, v = ring / 34
      const top = v < 0.46, bottom = v > 0.54
      const r = R * (top ? v / 0.46 : bottom ? (1 - v) / 0.46 : 1.02)
      const x = Math.cos(angle) * r, z = Math.sin(angle) * r * 0.93
      const ridge = 0.013 * Math.sin(x * 62) * (1 - Math.pow(r / R, 8))
      p.setXYZ(ring * 72 + a, x, (top ? H : bottom ? -H : lerp(H, -H, (v - 0.46) / 0.08)) + ridge, z)
    }
  }
  geometry.computeVertexNormals()
  const face = color('#b7b03a'), wet = color('#7f8a22'), rind = color('#3c5210')
  return paint(geometry, (c, x, y, z) => {
    const r = Math.hypot(x, z / 0.93) / R
    c.copy(face).lerp(wet, clamp(0.45 + noise(x * 13, 2, z * 13)) * 0.8).lerp(rind, smooth(seg(r, 0.86, 0.99)))
  })
}

// House sauce: a piped disc that can grow into a glossy drape with drips
function makeSauce(material) {
  const segments = 288
  const rand = random(21)
  const drips = Array.from({ length: 13 }, (_, i) => ({
    at: (i / 13) * TAU + (rand() - 0.5) * 0.3,
    width: 0.075 + rand() * 0.06,
    length: 0.22 + rand() * 0.62,
    start: rand() * 0.35,
  }))
  const { geometry, update } = polarGeometry(56, segments)
  const mesh = new THREE.Mesh(geometry, material)
  let key = ''
  mesh.userData.shape = (spread, drip) => {
    const next = `${spread.toFixed(3)}|${drip.toFixed(3)}`
    if (next === key) return
    key = next
    mesh.visible = spread > 0.01
    const reach = new Map()
    update((v, angle) => {
      let info = reach.get(angle)
      if (!info) {
        let finger = 0, extra = 0
        for (const d of drips) {
          let gap = Math.abs(angle - d.at) % TAU
          if (gap > Math.PI) gap = TAU - gap
          const g = Math.exp(-((gap / d.width) ** 4))
          finger = Math.max(finger, g)
          extra = Math.max(extra, g * d.length * easeOut(seg(drip, d.start, 1)))
        }
        const lip = 0.05 * noise(Math.cos(angle) * 3, 1, Math.sin(angle) * 3)
        info = { finger, length: spread * (0.9 + lip) + drip * (0.27 + lip) + extra }
        reach.set(angle, info)
      }
      const rim = 1.1, bend = 0.1
      const along = info.length * v
      const over = Math.max(0, along - rim), a = Math.min(over / bend, Math.PI / 2)
      const down = Math.max(0, over - bend * Math.PI / 2)
      const bead = 1 + 0.55 * info.finger * drip * smooth(seg(v, 0.72, 0.93))
      const thick = 0.065 * bead * Math.sqrt(Math.max(0, 1 - v ** 9)) * Math.min(1, spread * 2)
      const swirl = (1 - drip) * (0.016 * Math.sin(along * 34 - angle) + 0.13 * Math.exp(-((along / 0.13) ** 2))) * spread * smooth(1 - v)
      return [
        Math.min(along, rim) + bend * Math.sin(a) + thick * Math.sin(a),
        -bend * (1 - Math.cos(a)) - down + thick * Math.cos(a) + swirl,
      ]
    })
  }
  mesh.userData.shape(1, 0)
  return mesh
}

function makeBottle() {
  const bottle = new THREE.Group()
  const red = new THREE.MeshPhysicalMaterial({ color: '#c4120c', roughness: 0.28, clearcoat: 0.8, clearcoatRoughness: 0.2 })
  const points = [[0.045, 0], [0.065, 0], [0.16, 0.62], [0.2, 0.66], [0.43, 0.68], [0.45, 0.72], [0.45, 0.98], [0.43, 1.02], [0.47, 1.05], [0.62, 1.16], [0.66, 1.3], [0.66, 12], [0, 12]]
  bottle.add(new THREE.Mesh(new THREE.LatheGeometry(points.map(([x, y]) => new THREE.Vector2(x, y)), 72), red))
  const rib = new THREE.BoxGeometry(0.022, 0.24, 0.03)
  const ribs = new THREE.InstancedMesh(rib, red, 44)
  const dummy = new THREE.Object3D()
  for (let i = 0; i < 44; i++) {
    const a = (i / 44) * TAU
    dummy.position.set(Math.cos(a) * 0.452, 0.85, Math.sin(a) * 0.452)
    dummy.rotation.y = -a
    dummy.updateMatrix()
    ribs.setMatrixAt(i, dummy.matrix)
  }
  bottle.add(ribs)
  return bottle
}

/* ---------- where each layer sits ---------- */

const LAYERS = {
  //          stacked  apart  drop order
  base:     { stack: 0,     apart: 0,    order: -1 },
  pickles:  { stack: 0.4,   apart: 0.66, order: 0 },
  patty1:   { stack: 0.58,  apart: 1.05, order: 1 },
  patty2:   { stack: 0.9,   apart: 1.42, order: 2 },
  onions:   { stack: 1.12,  apart: 1.98, order: 3 },
  lettuce:  { stack: 1.22,  apart: 2.2,  order: 4 },
  sauce:    { stack: 1.27,  apart: 2.56, order: 5 },
  crown:    { stack: 1.34,  apart: 2.9,  order: 6 },
}
export const INTRO_SECONDS = 3.1

// [start x, end x, y above base, end y, spin] of the pieces that fly out while the sauce goes on
const FLYERS = [
  { kind: 'onion', x: -1.95, y: 2.15, z: 0.3, rx: 1.15, rz: 0.5, size: 1 },
  { kind: 'pickle', x: -2.2, y: 1.25, z: 0.5, rx: 0.9, rz: -0.35, size: 1 },
  { kind: 'onion', x: -1.8, y: 0.25, z: 0.6, rx: 1.3, rz: -0.6, size: 0.92 },
  { kind: 'onion', x: 1.85, y: 2.05, z: 0.2, rx: 1.2, rz: -0.5, size: 0.95 },
  { kind: 'pickle', x: 2.3, y: 1.5, z: 0.4, rx: 1.05, rz: 0.5, size: 1.05 },
  { kind: 'pickle', x: 1.95, y: 0.45, z: 0.6, rx: 1.0, rz: -0.6, size: 1.1 },
]

export function createBurgerScene(canvas, { small = false } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' })
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 0.96
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap

  const scene = new THREE.Scene()
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new RoomEnvironment()
  const environment = pmrem.fromScene(room, 0.04)
  room.dispose()
  pmrem.dispose()
  scene.environment = environment.texture
  scene.environmentIntensity = 0.3

  const DISTANCE = 15, FOV = 24
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 40)
  camera.position.z = DISTANCE
  const viewHeight = 2 * DISTANCE * Math.tan(THREE.MathUtils.degToRad(FOV / 2))

  const key = new THREE.DirectionalLight('#ffe3bd', 3.1)
  key.position.set(-3.5, 6, 6)
  key.castShadow = true
  key.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048)
  Object.assign(key.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 20 })
  key.shadow.normalBias = 0.03
  key.shadow.radius = 5
  const rim = new THREE.DirectionalLight('#ffb45e', 3.4)
  rim.position.set(4.5, 3, -5)
  const rimLeft = new THREE.DirectionalLight('#ffd9a0', 1.6)
  rimLeft.position.set(-5, 1.5, -4)
  scene.add(key, rim, rimLeft)

  const burger = new THREE.Group()
  scene.add(burger)

  const parts = {}
  for (const name of Object.keys(LAYERS)) {
    parts[name] = new THREE.Group()
    burger.add(parts[name])
  }

  parts.base.add(makeBase())
  parts.crown.add(makeCrown())

  const pickleGeometry = makePickleGeometry()
  const pickleMaterial = food({ roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.25 })
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU + 0.35
    const pickle = new THREE.Mesh(pickleGeometry, pickleMaterial)
    pickle.position.set(Math.cos(a) * 0.68, (i % 2) * 0.035, Math.sin(a) * 0.68)
    pickle.rotation.set((i % 2 ? 1 : -1) * 0.05, i * 1.3, 0.06)
    parts.pickles.add(pickle)
  }

  const pattyGeometry = makePattyGeometry(small ? 44 : 64)
  const pattyMaterial = food({ roughness: 0.52, clearcoat: 0.35, clearcoatRoughness: 0.45 })
  const cheeseGeometry = makeCheeseGeometry()
  const cheeseMaterial = new THREE.MeshPhysicalMaterial({ color: '#f58a00', roughness: 0.36, clearcoat: 0.45, clearcoatRoughness: 0.3, emissive: '#7a3a00', emissiveIntensity: 0.18 })
  ;['patty1', 'patty2'].forEach((name, i) => {
    const patty = new THREE.Mesh(pattyGeometry, pattyMaterial)
    patty.rotation.y = i * 2.1
    const cheese = new THREE.Mesh(cheeseGeometry, cheeseMaterial)
    cheese.position.y = 0.185
    cheese.rotation.y = 0.62 + i * 0.8
    parts[name].add(patty, cheese)
  })

  const onionMaterial = food({ roughness: 0.28, clearcoat: 0.6, clearcoatRoughness: 0.2 })
  const onionGeometries = [0.8, 0.56, 0.38].map(makeOnionGeometry)
  ;[[0, 0.12, 0.05, 0], [0, -0.16, -0.08, 0.05], [1, 0.3, 0.3, 0.07], [1, -0.36, 0.22, 0.02]].forEach(([g, x, z, y], i) => {
    const ring = new THREE.Mesh(onionGeometries[g], onionMaterial)
    ring.position.set(x, y, z)
    ring.rotation.set(0.04 * (i % 2 ? 1 : -1), i, 0.05)
    parts.onions.add(ring)
  })

  const leafA = makeLettuce(2), leafB = makeLettuce(17)
  leafB.rotation.y = 0.4
  leafB.position.y = -0.05
  leafB.scale.setScalar(0.97)
  parts.lettuce.add(leafA, leafB)

  const sauceMaterial = new THREE.MeshPhysicalMaterial({ color: '#ea741f', roughness: 0.24, clearcoat: 0.8, clearcoatRoughness: 0.16, side: THREE.DoubleSide, emissive: '#7a2c00', emissiveIntensity: 0.15 })
  const sauce = makeSauce(sauceMaterial)
  parts.sauce.add(sauce)

  const bottle = makeBottle()
  burger.add(bottle)

  const streamGeometry = new THREE.CylinderGeometry(1, 1, 1, 20, 24, true)
  streamGeometry.translate(0, 0.5, 0)
  const stream = new THREE.Mesh(streamGeometry, sauceMaterial)
  burger.add(stream)
  const pourStream = (x, z, from, to, radius) => {
    stream.visible = from - to > 0.02 && radius > 0.002
    stream.position.set(x, to, z)
    stream.scale.set(radius, Math.max(0.001, from - to), radius)
  }

  const flyers = FLYERS.map((f) => {
    const piece = new THREE.Group()
    if (f.kind === 'onion') {
      const outer = new THREE.Mesh(onionGeometries[1], onionMaterial)
      const inner = new THREE.Mesh(onionGeometries[2], onionMaterial)
      inner.position.y = 0.03
      piece.add(outer, inner)
    } else piece.add(new THREE.Mesh(pickleGeometry, pickleMaterial))
    burger.add(piece)
    return { ...f, piece }
  })

  scene.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true }
  })

  let width = 1, height = 1, pixelRatio = 1
  function resize(w, h, ratio) {
    if (w === width && h === height && ratio === pixelRatio) return
    width = w; height = h; pixelRatio = ratio
    renderer.setPixelRatio(ratio)
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }

  /**
   * s: scroll progress 0..1, intro: 0..1 (time), time: seconds,
   * frame: { x, y, unit } = where the burger's base sits in px and how big one burger unit is in px
   */
  function render({ s, intro, time, frame, still }) {
    const open = easeOut(seg(s, 0.3, 0.41))
    const close = easeInOut(seg(s, 0.55, 0.64))
    const apart = open * (1 - close)
    const introTime = intro * INTRO_SECONDS
    // High enough to be out of the frame on any screen shape
    const above = Math.max(5.4, frame.y / frame.unit + 0.6)

    for (const [name, layer] of Object.entries(LAYERS)) {
      const part = parts[name]
      let y = lerp(layer.stack, layer.apart, apart)

      if (name === 'crown') {
        // The lid lifts for the sauce, joins the layers, lifts again for the pour, then closes
        const up1 = easeInOut(seg(s, 0.01, 0.12)) * (1 - easeOut(seg(s, 0.3, 0.4)))
        const up2 = easeInOut(seg(s, 0.55, 0.62)) * (1 - easeInOut(seg(s, 0.7, 0.775)))
        y = lerp(y, above, Math.max(up1, up2))
      }

      let drop = 1
      if (layer.order >= 0 && intro < 1) {
        const t = introTime - 0.75 - layer.order * 0.27
        const fall = clamp(t / 0.42)
        drop = fall * fall
        const settle = t > 0.42 ? Math.exp(-(t - 0.42) * 9) * Math.sin((t - 0.42) * 26) * 0.05 : 0
        const hover = 0.04 * Math.sin(time * 1.7 + layer.order) * (1 - drop)
        y = lerp(layer.apart * 0.98 + 0.1 + hover, y, drop) + Math.abs(settle)
      }
      const float = still ? 0 : apart * 0.022 * Math.sin(time * 1.3 + layer.stack * 5)
      part.position.y = y + float
      part.rotation.z = (1 - drop) * 0.12 * (layer.order % 2 ? 1 : -1)
    }

    const sauced = intro < 1 ? 1 : 1 - easeInOut(seg(s, 0.02, 0.07))
    const spread = Math.max(sauced, easeOut(seg(s, 0.13, 0.27)))
    const drip = easeInOut(seg(s, 0.6, 0.76))
    sauce.userData.shape(spread, drip)
    // Tuck the leaves in under the drape
    parts.lettuce.scale.setScalar(lerp(1, 0.95, drip))

    const bottleIn = easeOut(seg(s, 0.05, 0.13)) * (1 - easeInOut(seg(s, 0.265, 0.33)))
    const swirl = seg(s, 0.12, 0.27) * TAU * 2.5, reach = 0.3 * seg(s, 0.13, 0.2) * (1 - seg(s, 0.24, 0.27))
    const bx = Math.cos(swirl) * reach, bz = Math.sin(swirl) * reach
    bottle.visible = bottleIn > 0.001
    bottle.position.set(bx, lerp(above, 1.78, bottleIn), bz)
    bottle.rotation.z = -bx * 0.22

    if (s < 0.4) {
      const flow = smooth(seg(s, 0.125, 0.14)) * (1 - smooth(seg(s, 0.255, 0.27)))
      pourStream(bx, bz, bottle.position.y + 0.02, LAYERS.sauce.stack, 0.05 * flow)
    } else {
      // Thick pour from above the frame: the head falls in, and later the tail falls out
      const surface = LAYERS.sauce.stack + 0.03
      pourStream(0, 0, lerp(above, surface, easeInOut(seg(s, 0.69, 0.73))), lerp(above, surface, easeInOut(seg(s, 0.59, 0.625))), 0.1 + 0.012 * Math.sin(time * 7))
    }

    const out = easeOut(seg(s, 0.05, 0.17)), gone = easeInOut(seg(s, 0.24, 0.33))
    for (const f of flyers) {
      const travel = out + gone * 1.6
      f.piece.visible = out > 0 && gone < 1
      f.piece.position.set(f.x * travel, lerp(1, f.y, out) + gone * (f.y - 0.9), f.z * travel)
      f.piece.scale.setScalar(f.size * Math.min(1, out * 2.5) * 0.92)
      f.piece.rotation.set(f.rx + s * 7, s * 4, f.rz + s * 6 * Math.sign(f.x))
    }
    // Flying pieces stay level with the camera while the burger itself turns
    const sway = still ? 0 : 0.09 * Math.sin(time * 0.55)
    const turn = sway + s * 2.6
    for (const part of Object.values(parts)) part.rotation.y = turn

    const pxPerWorld = height / viewHeight
    const k = frame.unit / pxPerWorld
    burger.scale.setScalar(k)
    burger.position.set((frame.x - width / 2) / pxPerWorld, (height / 2 - frame.y) / pxPerWorld, 0)
    burger.rotation.x = lerp(0.2, 0.13, apart)
    renderer.render(scene, camera)
  }

  function dispose() {
    scene.traverse((o) => {
      if (o.isInstancedMesh) o.dispose()
      if (o.isMesh) { o.geometry.dispose(); o.material.dispose() }
    })
    environment.dispose()
    renderer.dispose()
  }

  return { render, resize, dispose }
}
