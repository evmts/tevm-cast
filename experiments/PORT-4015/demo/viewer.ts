/** Time-travel trace view: a fixed number of rows around the current step, whatever the trace length. */
export type Source = {
  length: number
  row(i: number): { pc: number; op: string; gas: number; gasCost: number; depth: number; address: string }
  state(i: number): { stack: bigint[]; memory: Uint8Array }
  explain?(i: number, fromTop: number): string
}
const ROWS = 15
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = '') => Object.assign(document.createElement(tag), { textContent: text })

export function mountViewer(host: HTMLElement, src: Source, start = 0, headline = '') {
  const why = el('pre', headline)
  why.hidden = !headline
  const slider = Object.assign(el('input'), { type: 'range', min: '0', max: String(src.length - 1), step: '1' })
  slider.setAttribute('aria-label', 'Step')
  const table = el('table')
  const head = table.createTHead().insertRow()
  for (const h of ['Step', 'PC', 'Op', 'Gas cost', 'Gas left', 'Depth']) head.append(Object.assign(el('th', h), { scope: 'col' }))
  const body = table.createTBody()
  const panes = el('div'); panes.className = 'panes'
  const stack = el('div'), memory = el('pre'), origin = el('pre')
  memory.tabIndex = 0
  panes.append(stack, memory, origin)
  const bar = el('div'); bar.className = 'bar'
  for (const [label, by] of [['−100', -100], ['Previous step', -1], ['Next step', 1], ['+100', 100]] as const) {
    const b = Object.assign(el('button', label), { type: 'button' })
    b.addEventListener('click', () => go(at + by))
    bar.append(b)
  }
  let at = 0
  function go(i: number) {
    at = Math.max(0, Math.min(src.length - 1, i))
    slider.value = String(at)
    const row = src.row(at)
    slider.setAttribute('aria-valuetext', `step ${at + 1} of ${src.length}, ${row.op}`)
    const first = Math.max(0, Math.min(src.length - ROWS, at - (ROWS >> 1)))
    body.replaceChildren()
    for (let k = first; k < Math.min(src.length, first + ROWS); k++) {
      const r = src.row(k), tr = body.insertRow()
      if (k === at) tr.setAttribute('aria-current', 'step')
      for (const c of [k, r.pc, r.op, r.gasCost, r.gas, r.depth]) tr.insertCell().textContent = String(c)
    }
    const s = src.state(at)
    stack.replaceChildren(el('strong', `Stack (${s.stack.length})`))
    s.stack.slice(-16).reverse().forEach((v, n) => {
      const b = Object.assign(el('button', `0x${v.toString(16)}`), { type: 'button', title: 'Where did this come from?' })
      b.style.cssText = 'display:block;overflow:hidden;text-overflow:ellipsis;max-width:100%'
      b.disabled = !src.explain
      b.addEventListener('click', () => { origin.textContent = src.explain!(at, n) })
      stack.append(b)
    })
    const lines = [`Memory (${s.memory.length} bytes)`]
    for (let o = 0; o < Math.min(s.memory.length, 1024); o += 32) lines.push(`${o.toString(16).padStart(4, '0')}  ${Array.from(s.memory.subarray(o, o + 32), (b) => b.toString(16).padStart(2, '0')).join('')}`)
    memory.textContent = lines.join('\n')
  }
  slider.addEventListener('input', () => go(Number(slider.value)))
  host.replaceChildren(why, slider, bar, table, panes)
  host.hidden = false
  go(start)
  return { go }
}
