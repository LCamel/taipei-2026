import { statSync } from 'node:fs'
import { defineConfig } from 'vite'

const publicDir = 'data/processed'
const mapDataSizes = ['neighborhoods.geojson', 'districts.geojson', 'validation.json'].map(name =>
  statSync(new URL(`./${publicDir}/${name}`, import.meta.url), { throwIfNoEntry: false })?.size ?? 0,
)
const mapDataSize = mapDataSizes.includes(0) ? 0 : mapDataSizes.reduce((sum, size) => sum + size, 0)

export default defineConfig({
  base: './',
  publicDir,
  define: { __MAP_DATA_SIZE__: JSON.stringify(mapDataSize) },
})
