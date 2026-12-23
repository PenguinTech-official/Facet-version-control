/** 3D model files Quick Look can show (kept apart from ModelView so three.js loads only when one is opened). */
export const MODEL_EXTS = ['glb', 'gltf', 'fbx', 'obj', 'stl', 'ply', 'dae', '3mf', 'usdz', '3ds', 'bvh']
export const isModel = (name: string): boolean => MODEL_EXTS.includes((name.split('.').pop() ?? '').toLowerCase())
