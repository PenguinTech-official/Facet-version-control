import { useEffect, useRef, useState } from 'react'
import { Bone, Crosshair, Pause, Play, RotateCcw } from 'lucide-react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js'
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js'
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js'
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js'
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js'
import { ColladaLoader } from 'three/examples/jsm/loaders/ColladaLoader.js'
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js'
import { USDZLoader } from 'three/examples/jsm/loaders/USDZLoader.js'
import { TDSLoader } from 'three/examples/jsm/loaders/TDSLoader.js'
import { BVHLoader } from 'three/examples/jsm/loaders/BVHLoader.js'
import { mediaUrl } from '@shared/media'

/**
 * Quick Look for 3D models: glTF/GLB, FBX, OBJ (+MTL), STL, PLY, Collada, 3MF, USDZ, 3DS and BVH. Drag to turn,
 * wheel to zoom, right-drag to pan. Animations play (pick one when there are several). Animations with no mesh,
 * only bones (BVH motion capture, or an FBX/glTF with just a skeleton), show the skeleton moving.
 */


/** Relative files a model points at (textures, .bin, .mtl) are read from the model's own folder. */
const REL = 'facet-rel://x/'

interface Loaded {
  object: THREE.Object3D
  clips: THREE.AnimationClip[]
}

async function loadModel(path: string): Promise<Loaded> {
  const ext = (path.split('.').pop() ?? '').toLowerCase()
  const dir = path.replace(/[\\/][^\\/]*$/, '')
  const manager = new THREE.LoadingManager()
  manager.setURLModifier((url) => {
    if (!url.startsWith(REL)) return url
    // "textures/wood.png" or "..\\maps\\a.jpg", as the model names it.
    const rel = decodeURIComponent(url.slice(REL.length)).replace(/\//g, '\\')
    const parts = (dir + '\\' + rel).split('\\')
    const out: string[] = []
    for (const p of parts) {
      if (p === '..') out.pop()
      else if (p && p !== '.') out.push(p)
    }
    return mediaUrl('file', out.join('\\'))
  })
  const file = mediaUrl('file', path)
  const bytes = async (): Promise<ArrayBuffer> => {
    const r = await fetch(file)
    if (!r.ok) throw new Error("Can't read the file.")
    return r.arrayBuffer()
  }
  const text = async (): Promise<string> => new TextDecoder().decode(await bytes())

  switch (ext) {
    case 'glb':
    case 'gltf': {
      const gltf = await new GLTFLoader(manager).parseAsync(await bytes(), REL)
      return { object: gltf.scene, clips: gltf.animations }
    }
    case 'fbx': {
      const obj = new FBXLoader(manager).parse(await bytes(), REL)
      return { object: obj, clips: obj.animations }
    }
    case 'obj': {
      const src = await text()
      const loader = new OBJLoader(manager)
      const mtl = /^\s*mtllib\s+(.+?)\s*$/m.exec(src)?.[1]
      if (mtl) {
        try {
          const r = await fetch(manager.resolveURL(REL + mtl))
          if (r.ok) {
            const materials = new MTLLoader(manager).parse(await r.text(), REL)
            materials.preload()
            loader.setMaterials(materials)
          }
        } catch {
          // no materials: grey
        }
      }
      return { object: loader.parse(src), clips: [] }
    }
    case 'stl':
    case 'ply': {
      const geo = ext === 'stl' ? new STLLoader(manager).parse(await bytes()) : new PLYLoader(manager).parse(await bytes())
      geo.computeVertexNormals()
      const mat = new THREE.MeshStandardMaterial({ color: geo.hasAttribute('color') ? 0xffffff : 0xb8bcc8, vertexColors: geo.hasAttribute('color'), metalness: 0.1, roughness: 0.6 })
      return { object: new THREE.Mesh(geo, mat), clips: [] }
    }
    case 'dae': {
      const c = new ColladaLoader(manager).parse(await text(), REL)
      return { object: c?.scene ?? new THREE.Group(), clips: (c?.scene as THREE.Object3D | undefined)?.animations ?? [] }
    }
    case '3mf':
      return { object: new ThreeMFLoader(manager).parse(await bytes()), clips: [] }
    case 'usdz':
      return { object: new USDZLoader(manager).parse(await bytes()), clips: [] }
    case '3ds':
      return { object: new TDSLoader(manager).parse(await bytes(), REL), clips: [] }
    case 'bvh': {
      // Motion capture: bones only.
      const r = new BVHLoader(manager).parse(await text())
      const root = new THREE.Group()
      root.add(r.skeleton.bones[0])
      return { object: root, clips: [r.clip] }
    }
    default:
      throw new Error('Not a 3D model Vexa can show.')
  }
}

/** The box around the model; for bones only, around the bones themselves (they have no size of their own). */
function boundsOf(obj: THREE.Object3D): THREE.Box3 {
  obj.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(obj)
  if (!box.isEmpty() && box.getSize(new THREE.Vector3()).length() > 1e-6) return box
  const p = new THREE.Vector3()
  obj.traverse((o) => {
    if ((o as THREE.Bone).isBone || o.children.length === 0) box.expandByPoint(o.getWorldPosition(p))
  })
  return box
}

export default function ModelView({ path }: { path: string }) {
  const host = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState('Opening…')
  const [info, setInfo] = useState('')
  const [clips, setClips] = useState<string[]>([])
  const [clip, setClip] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [bones, setBones] = useState<{ has: boolean; mesh: boolean }>({ has: false, mesh: true })
  const [showBones, setShowBones] = useState(false)
  const [inPlace, setInPlace] = useState(false)
  const api = useRef<{ play(i: number): void; pause(p: boolean): void; bones(on: boolean): void; reset(): void; inPlace(on: boolean): void } | null>(null)

  useEffect(() => {
    const el = host.current
    if (!el) return
    let disposed = false
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 10000)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.6))
    const sun = new THREE.DirectionalLight(0xffffff, 1.8)
    sun.position.set(3, 6, 4)
    scene.add(sun)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    const clock = new THREE.Clock()
    let mixer: THREE.AnimationMixer | null = null
    let helper: THREE.SkeletonHelper | null = null
    let model: THREE.Object3D | null = null
    let loaded: Loaded | null = null
    let home = { pos: new THREE.Vector3(), target: new THREE.Vector3() }
    /** "In place": the part that carries the motion (the hips, or the moving node) keeps its start spot across the floor. */
    let pin: { node: THREE.Object3D; x: number; z: number } | null = null
    let inPlace = false
    const motionRoot = (root: THREE.Object3D, clip?: THREE.AnimationClip): THREE.Object3D | null => {
      let bone: THREE.Object3D | null = null
      root.traverse((o) => {
        if (!bone && (o as THREE.Bone).isBone && !(o.parent as THREE.Bone | null)?.isBone) bone = o
      })
      if (bone) return bone
      const track = clip?.tracks.find((t) => t.name.endsWith('.position'))
      if (!track) return null
      const name = track.name.slice(0, -'.position'.length)
      return root.getObjectByName(name) ?? (root.uuid === name ? root : null)
    }

    const resize = (): void => {
      const w = el.clientWidth
      const h = el.clientHeight
      renderer.setSize(w, h, false)
      camera.aspect = w / Math.max(1, h)
      camera.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    resize()

    renderer.setAnimationLoop(() => {
      mixer?.update(clock.getDelta())
      if (inPlace && pin) {
        pin.node.position.x = pin.x
        pin.node.position.z = pin.z
      }
      controls.update()
      renderer.render(scene, camera)
    })

    void loadModel(path)
      .then((l) => {
        if (disposed) return
        loaded = l
        model = l.object
        scene.add(model)
        let meshes = 0
        let tris = 0
        let boneCount = 0
        model.traverse((o) => {
          const m = o as THREE.Mesh
          if (m.isMesh) {
            meshes++
            const g = m.geometry
            tris += g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3
          }
          if ((o as THREE.Bone).isBone) boneCount++
        })
        // Bones and no mesh (motion capture): the skeleton is what's shown.
        if (boneCount) {
          helper = new THREE.SkeletonHelper(model)
          ;(helper.material as THREE.LineBasicMaterial).linewidth = 2
          helper.visible = meshes === 0
          scene.add(helper)
        }
        setBones({ has: boneCount > 0, mesh: meshes > 0 })
        setShowBones(meshes === 0 && boneCount > 0)
        if (l.clips.length) {
          const node = motionRoot(model, l.clips[0])
          if (node) pin = { node, x: node.position.x, z: node.position.z }
          mixer = new THREE.AnimationMixer(model)
          mixer.clipAction(l.clips[0]).play()
          // Frame the whole motion: a few moments of the clip, not just the first pose.
          mixer.update(l.clips[0].duration / 2)
        }
        const box = boundsOf(model)
        if (mixer) mixer.setTime(0)
        const size = box.getSize(new THREE.Vector3()).length() || 1
        const center = box.getCenter(new THREE.Vector3())
        controls.target.copy(center)
        camera.near = size / 1000
        camera.far = size * 100
        camera.position.copy(center).add(new THREE.Vector3(0.6, 0.45, 1).normalize().multiplyScalar(size * 1.15))
        camera.updateProjectionMatrix()
        home = { pos: camera.position.clone(), target: center.clone() }
        const grid = new THREE.GridHelper(size * 2, 20, 0x555566, 0x333344)
        grid.position.set(center.x, box.min.y, center.z)
        scene.add(grid)
        setClips(l.clips.map((c, i) => c.name || `Animation ${i + 1}`))
        setInfo(
          [meshes ? `${Math.round(tris).toLocaleString()} triangle${Math.round(tris) === 1 ? '' : 's'}` : null, boneCount ? `${boneCount} bone${boneCount === 1 ? '' : 's'}` : null, l.clips.length ? `${l.clips.length} animation${l.clips.length === 1 ? '' : 's'}` : null]
            .filter(Boolean)
            .join(' · ')
        )
        setStatus('')
      })
      .catch((err: unknown) => !disposed && setStatus(err instanceof Error ? `Can't show this model: ${err.message}` : "Can't show this model."))

    api.current = {
      play: (i) => {
        if (!mixer || !loaded) return
        mixer.stopAllAction()
        mixer.clipAction(loaded.clips[i]).reset().play()
      },
      pause: (p) => {
        if (mixer) mixer.timeScale = p ? 0 : 1
      },
      bones: (on) => {
        if (helper) helper.visible = on
      },
      inPlace: (on) => {
        inPlace = on
        if (!on || !pin || !model) return
        // Look at where the model now stays.
        pin.node.position.x = pin.x
        pin.node.position.z = pin.z
        const c = boundsOf(model).getCenter(new THREE.Vector3())
        camera.position.add(c.clone().sub(controls.target))
        controls.target.copy(c)
        home = { pos: camera.position.clone(), target: c.clone() }
      },
      reset: () => {
        camera.position.copy(home.pos)
        controls.target.copy(home.target)
      }
    }

    return () => {
      disposed = true
      api.current = null
      ro.disconnect()
      renderer.setAnimationLoop(null)
      controls.dispose()
      scene.traverse((o) => {
        const m = o as THREE.Mesh
        m.geometry?.dispose()
        const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : []
        for (const mat of mats) {
          for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose()
          mat.dispose()
        }
      })
      renderer.dispose()
      renderer.domElement.remove()
    }
  }, [path])

  return (
    <div className="model-view">
      <div className="model-canvas" ref={host} />
      {status && <div className="model-status">{status}</div>}
      {!status && (
        <div className="model-bar">
          <span className="model-info">{info}</span>
          {clips.length > 0 && (
            <>
              <button
                className="tool-btn"
                onClick={() => {
                  api.current?.pause(playing)
                  setPlaying(!playing)
                }}
                aria-label={playing ? 'Pause' : 'Play'}
                title={playing ? 'Pause' : 'Play'}
              >
                {playing ? <Pause size={14} /> : <Play size={14} />}
              </button>
              <button
                className={`tool-btn${inPlace ? ' active' : ''}`}
                onClick={() => {
                  api.current?.inPlace(!inPlace)
                  setInPlace(!inPlace)
                }}
                aria-label="Keep in place"
                aria-pressed={inPlace}
                title="Keep in place: the animation plays without walking away"
              >
                <Crosshair size={14} />
              </button>
              {clips.length > 1 && (
                <select
                  value={clip}
                  onChange={(e) => {
                    const i = Number(e.target.value)
                    setClip(i)
                    api.current?.play(i)
                  }}
                  aria-label="Animation"
                >
                  {clips.map((c, i) => (
                    <option key={i} value={i}>
                      {c}
                    </option>
                  ))}
                </select>
              )}
            </>
          )}
          {bones.has && bones.mesh && (
            <button
              className={`tool-btn${showBones ? ' active' : ''}`}
              onClick={() => {
                api.current?.bones(!showBones)
                setShowBones(!showBones)
              }}
              aria-label="Show the skeleton"
              title="Show the skeleton"
            >
              <Bone size={14} />
            </button>
          )}
          <button className="tool-btn" onClick={() => api.current?.reset()} aria-label="Back to the start view" title="Back to the start view">
            <RotateCcw size={14} />
          </button>
        </div>
      )}
    </div>
  )
}
