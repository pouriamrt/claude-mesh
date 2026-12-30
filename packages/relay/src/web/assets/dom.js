/**
 * Builds an element. Strings become text nodes, so nothing a teammate wrote is ever parsed as HTML.
 * @param {string} tag
 * @param {Record<string, unknown>} [props] `on…` functions become listeners; true, false and null work as for attributes.
 * @param {...(Node | string | null | undefined | false)} children
 * @returns {HTMLElement}
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue
    if (typeof value === 'function') el.addEventListener(name.slice(2), /** @type {EventListener} */ (value))
    else el.setAttribute(name, value === true ? '' : String(value))
  }
  for (const child of children) if (child) el.append(child)
  return el
}

/** @param {string} id @returns {any} */
export const $ = id => {
  const el = document.getElementById(id)
  if (!el) throw new Error(`missing #${id}`)
  return el
}

/** @param {HTMLElement} el @param {string} text Skips the write when nothing changed, so screen readers stay quiet. */
export function setText(el, text) {
  if (el.textContent !== text) el.textContent = text
}

/**
 * A command to copy. navigator.clipboard only exists over HTTPS and on localhost, and most relays are plain HTTP.
 * @param {string} text
 */
export function copyable(text) {
  const code = h('code', {}, text)
  const button = h('button', { type: 'button', onclick: copy }, 'Copy')
  async function copy() {
    let ok = false
    try {
      await navigator.clipboard.writeText(text)
      ok = true
    } catch {
      getSelection()?.selectAllChildren(code)
      ok = document.execCommand('copy')
    }
    button.textContent = ok ? 'Copied' : 'Press Ctrl+C or ⌘C'
    setTimeout(() => { button.textContent = 'Copy' }, 3000)
  }
  return h('div', { class: 'copyable' }, h('pre', {}, code), button)
}

/** @param {{ title: string, text: string, action: string }} o @returns {Promise<boolean>} */
export async function confirmAction({ title, text, action }) {
  const dialog = $('confirm')
  // One click must not answer two questions, so this one waits its turn.
  while (dialog.open) await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }))
  $('confirm-title').textContent = title
  $('confirm-text').textContent = text
  $('confirm-yes').textContent = action
  dialog.returnValue = ''
  dialog.showModal()
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true })
  })
}
