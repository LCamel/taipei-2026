import { ElectionMap, type Area, type Collection } from './map'
import './style.css'

declare const __MAP_DATA_SIZE__: number

type Report = {
  data_status: 'missing' | 'rejected' | 'verified'
  geography: { neighborhoods: number }
  mapping: { matched_neighborhoods: number }
  results: {
    candidate_totals: { name: string; official_votes: number }[]
    vote_corrections?: { station_id: string; source_url: string }[]
  }
  official_city_valid_votes: number
}

function get<T extends HTMLElement>(id: string): T {
  const result = document.getElementById(id)
  if (!result) throw new Error(`Missing element ${id}`)
  return result as T
}

const nf = new Intl.NumberFormat('zh-TW')
const rate = (value: number | null) => value === null ? '—' : `${value.toFixed(2)}%`
const votes = (value: number | null) => value === null ? '—' : nf.format(value)
const tooltip = get('tooltip')
const detailTitle = get('detail-title')
const detailBody = get('detail-body')
const viewport = get('viewport')
const notice = get('map-notice')
const selectDistrict = get<HTMLSelectElement>('district')
const height = get<HTMLInputElement>('height')
const neighborhoodParameter = 'neighborhood'

async function loadMapData() {
  const total = __MAP_DATA_SIZE__
  const controller = new AbortController()
  let received = 0
  let displayed = -1

  function updateProgress(bytes: number) {
    if (!total || controller.signal.aborted) return
    received += bytes
    const percentage = Math.min(100, Math.floor(received / total * 100))
    if (percentage === displayed) return
    displayed = percentage
    notice.textContent = `載入地圖 ${percentage}%`
  }

  async function fetchData<T>(name: string): Promise<T> {
    const response = await fetch(`${import.meta.env.BASE_URL}${name}`, { signal: controller.signal })
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
    if (!total || !response.body) return response.json() as Promise<T>

    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, stream) {
        updateProgress(chunk.byteLength)
        stream.enqueue(chunk)
      },
    }))
    return new Response(body).json() as Promise<T>
  }

  updateProgress(0)
  try {
    return await Promise.all([
      fetchData<Collection<Area>>('neighborhoods.geojson'),
      fetchData<Collection<Pick<Area, 'district'>>>('districts.geojson'),
      fetchData<Report>('validation.json'),
    ])
  } catch (error) {
    controller.abort()
    throw error
  }
}

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const element = document.createElement(tag)
  element.textContent = text
  return element
}

function rows(entries: [string, string][]) {
  const list = document.createElement('dl')
  for (const [label, value] of entries) list.append(node('dt', label), node('dd', value))
  return list
}

function titleOf(area: Area, separator = ' ') {
  return [area.district, area.village, `${area.neighborhood.replaceAll(',', '、')}鄰`].join(separator)
}

function leadMargin(margin: number | null) {
  if (margin === null) return '—'
  if (margin === 0) return '平手 · 0.00'
  const leader = margin < 0 ? '蔣萬安' : '沈伯洋'
  return `${leader}領先 ${Math.abs(margin).toFixed(2)}`
}

function describe(area: Area, expanded: boolean, correctionUrl?: string) {
  const content = document.createDocumentFragment()
  if (area.status === 'no_residents') {
    content.append(node('p', area.status_reason ?? '選舉期間無住戶。'))
    return content
  }
  const stationId = area.station_id ? `第 ${area.station_id} 所` : area.station_candidates?.replaceAll('|', '、')
  if (stationId || area.station_name) content.append(node('p', [stationId, area.station_name].filter(Boolean).join('　')))
  if (expanded && area.station_address) content.append(node('p', area.station_address))
  if (area.status === 'missing_votes') content.append(node('p', '逐所開票明細待取得。'))
  if (area.status === 'unmatched') content.append(node('p', '投開票所配對資料不足。'))
  if (area.status === 'split') content.append(node('p', '此圖形涉及多個投開票所。'))
  if (area.status === 'zero_valid') content.append(node('p', '本所有效票為 0，無法計算得票率。'))
  if (area.valid_votes !== null) {
    content.append(rows([
      ['沈伯洋', `${votes(area.shen_votes)} 票 · ${rate(area.shen_pct)}`],
      ['蔣萬安', `${votes(area.chiang_votes)} 票 · ${rate(area.chiang_pct)}`],
      ['有效票', votes(area.valid_votes)],
      ['差距（百分點）', leadMargin(area.margin_pp)],
    ]))
    content.append(node('p', '資料層級 · 投開票所'))
    if (correctionUrl) {
      const note = node('p', '本所票數已依臺北市選委會公告更正。')
      if (expanded) {
        const source = node('a', '票數更正公告')
        source.href = correctionUrl
        source.target = '_blank'
        source.rel = 'noopener'
        note.append(' ', source)
      }
      content.append(note)
    }
  }
  if (expanded && area.alternate_indigenous_stations) {
    const ids = area.alternate_indigenous_stations.replaceAll('|', '、')
    content.append(node('p', `另有原住民投票所 ${ids}，詳見驗證報告。`))
  }
  return content
}

function dataStatus(report: Report) {
  const coverage = `投開票所配對 ${nf.format(report.mapping.matched_neighborhoods)} / ${nf.format(report.geography.neighborhoods)} 鄰`
  const warning = {
    missing: '逐所得票明細待取得',
    rejected: '逐所得票明細未通過驗證',
    verified: null,
  }[report.data_status]
  get('data-state').textContent = `(${coverage}${warning ? ` · ${warning}` : ''})`
}

function showCity(report: Report) {
  detailTitle.textContent = '全市官方開票'
  const valid = report.official_city_valid_votes
  const leading = ['沈伯洋', '蔣萬安'].map(name => {
    const count = report.results.candidate_totals.find(item => item.name === name)?.official_votes ?? null
    const percent = count === null || !valid ? null : count / valid * 100
    return [name, `${votes(count)} 票 · ${rate(percent)}`] as [string, string]
  })
  detailBody.replaceChildren(rows([...leading, ['有效票', votes(valid)]]),
    node('p', '指向地圖或點選範圍以查看投開票所。'))
}

function showNeighborhood(area: Area, correctionUrl?: string) {
  detailTitle.textContent = titleOf(area)
  detailBody.replaceChildren(describe(area, true, correctionUrl))
}

function updateNeighborhoodLink(reference: string | null) {
  const url = new URL(window.location.href)
  if (url.searchParams.get(neighborhoodParameter) === reference) return
  if (reference === null) url.searchParams.delete(neighborhoodParameter)
  else url.searchParams.set(neighborhoodParameter, reference)
  history.replaceState(history.state, '', url)
}

function neighborhoodFromLink(neighborhoods: Collection<Area>) {
  const value = new URL(window.location.href).searchParams.get(neighborhoodParameter)
  if (!value) return undefined
  const reference = value.normalize('NFKC').replace(/\s+/g, '').replace(/里第?0*(\d+)鄰$/, '里$1鄰')
  return neighborhoods.features.find(({ properties: area }) =>
    area.neighborhood_id === reference || titleOf(area, '') === reference ||
    area.neighborhood.split(',').some(number => `${area.district}${area.village}${number}鄰` === reference),
  )
}

function enableFullscreen() {
  const workspace = get('workspace')
  if (!document.fullscreenEnabled || !workspace.requestFullscreen) return

  const button = get<HTMLButtonElement>('fullscreen')
  button.hidden = false
  document.addEventListener('fullscreenchange', () => {
    const label = document.fullscreenElement === workspace ? '退出全螢幕' : '全螢幕'
    button.setAttribute('aria-label', label)
    button.dataset.tooltip = label
    tooltip.hidden = true
  })
  button.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement === workspace) await document.exitFullscreen()
      else await workspace.requestFullscreen()
      notice.hidden = true
    } catch (error) {
      console.error(error)
      notice.textContent = '瀏覽器無法切換全螢幕。'
      notice.hidden = false
    }
  })
}

async function initialize() {
  const [neighborhoods, districts, report] = await loadMapData()
  notice.textContent = '繪製地圖…'
  // Let the browser paint the status before building the map meshes.
  await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  dataStatus(report)
  showCity(report)
  const limit = Math.max(10, Math.ceil(Math.max(...neighborhoods.features.map(
    ({ properties }) => Math.abs(properties.margin_pp ?? 0),
  )) / 10) * 10)
  const max = report.data_status === 'verified' ? limit : 100
  get('legend-left').textContent = nf.format(max)
  get('legend-right').textContent = nf.format(max)
  const voteCorrections = new Map<string, string>(report.results.vote_corrections?.map(
    ({ station_id, source_url }) => [station_id, source_url],
  ))
  const correctionFor = (area: Area) => voteCorrections.get(area.station_id ?? '')

  let map: ElectionMap
  try {
    map = new ElectionMap(viewport, get('north'), place => {
      if (!place) {
        tooltip.hidden = true
        return
      }
      tooltip.replaceChildren(node('strong', titleOf(place.area)), describe(place.area, false, correctionFor(place.area)))
      tooltip.hidden = false
      const maxX = viewport.clientWidth - tooltip.offsetWidth - 8
      const maxY = viewport.clientHeight - tooltip.offsetHeight - 8
      tooltip.style.left = `${Math.max(8, Math.min(place.x + 14, maxX))}px`
      tooltip.style.top = `${Math.max(8, Math.min(place.y + 14, maxY))}px`
    }, area => {
      showNeighborhood(area, correctionFor(area))
      updateNeighborhoodLink(titleOf(area, ''))
    })
  } catch (error) {
    console.error(error)
    notice.textContent = '瀏覽器無法啟用 WebGL。仍可下載資料及驗證報告。'
    return
  }
  for (const { properties } of districts.features) {
    selectDistrict.add(new Option(properties.district, properties.district))
  }
  selectDistrict.addEventListener('change', () => {
    tooltip.hidden = true
    map.setDistrict(selectDistrict.value)
    showCity(report)
    updateNeighborhoodLink(null)
  })
  height.addEventListener('input', () => {
    get('height-value').textContent = `${height.valueAsNumber.toFixed(1)}×`
    map.setHeight(height.valueAsNumber)
  })
  const viewToggle = get<HTMLButtonElement>('view-toggle')
  const dragMode = get<HTMLButtonElement>('drag-mode')
  let trackpadMode = true
  let currentView: '2d' | '3d' = '3d'
  let mouseInputActive = navigator.maxTouchPoints === 0

  function updateDragMode() {
    map.setTrackpadMode(trackpadMode)
    const label = trackpadMode ? '轉/移' : '移/轉'
    const buttons = trackpadMode ? '左鍵旋轉、右鍵平移' : '左鍵平移、右鍵旋轉'
    const description = `3D ${buttons}。點選切換。`
    dragMode.textContent = label
    dragMode.dataset.tooltip = description
    dragMode.setAttribute('aria-label', `${label}。${description}`)
  }

  function updateDragModeVisibility() {
    dragMode.hidden = currentView === '2d' || !mouseInputActive
  }

  function updatePointerInput(event: PointerEvent) {
    if (!event.pointerType) return
    const isMouse = event.pointerType === 'mouse'
    if (mouseInputActive === isMouse) return
    mouseInputActive = isMouse
    updateDragModeVisibility()
  }

  function setView(view: '2d' | '3d') {
    currentView = view
    const is2d = view === '2d'
    const label = is2d ? '3D' : '2D'
    viewToggle.textContent = label
    viewToggle.setAttribute('aria-label', `切換為 ${label}`)
    tooltip.hidden = true
    map.setView(view)
    height.disabled = is2d
    updateDragModeVisibility()
  }
  viewToggle.addEventListener('click', () => setView(currentView === '3d' ? '2d' : '3d'))
  dragMode.addEventListener('click', () => {
    trackpadMode = !trackpadMode
    updateDragMode()
  })
  document.addEventListener('pointermove', updatePointerInput, { passive: true })
  document.addEventListener('pointerdown', updatePointerInput, { passive: true })
  updateDragMode()

  const linkedArea = neighborhoodFromLink(neighborhoods)
  if (linkedArea) selectDistrict.value = ''
  setView(linkedArea ? '2d' : '3d')
  map.setDistrictBoundaries(districts)
  map.setAreas(neighborhoods, max)
  map.fit(linkedArea?.geometry)
  if (linkedArea) showNeighborhood(linkedArea.properties, correctionFor(linkedArea.properties))
  notice.hidden = true
  viewToggle.hidden = false
  get('reset').addEventListener('click', () => map.fit())
  enableFullscreen()
}

initialize().catch(error => {
  console.error(error)
  notice.textContent = '地圖或驗證報告載入失敗。'
  get('data-state').textContent = '(資料載入失敗)'
})
