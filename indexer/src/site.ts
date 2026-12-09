import * as cheerio from 'cheerio'
import type { AnyNode, Element } from 'domhandler'
import type { Doc, Section } from './types.ts'

/** All <loc> URLs in a sitemap (the site uses a single flat sitemap). */
export function parseSitemap(xml: string): string[] {
  const $ = cheerio.load(xml, { xml: true })
  return $('url > loc')
    .map((_, el) => $(el).text().trim())
    .get()
    .filter(Boolean)
}

// Elements that start a new line of text. Everything else is inline and
// joins onto the current line (so <span>230+</span> <span>Hours</span>
// becomes "230+ Hours").
const BLOCK = new Set([
  'p', 'div', 'section', 'article', 'header', 'main', 'aside', 'li', 'ul', 'ol',
  'pre', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'td', 'th', 'figure',
  'figcaption', 'dl', 'dt', 'dd', 'br', 'hr', 'h4', 'h5', 'h6', 'details', 'summary',
])
const HEADING = new Set(['h2', 'h3'])

// Page furniture that isn't content: navigation, call-to-action buttons
// ("View Project", "Read the Full Journal ↗"), decorative numbering.
const REMOVE = [
  'script', 'style', 'noscript', 'svg', 'nav', 'footer', 'form', 'button',
  'iframe', '.skip-link', '.back-link', '.entry-nav', '[aria-hidden="true"]',
  '.project-link', '.hero-buttons', '.journal-banner-cta', '.project-num',
].join(', ')

/** Lines with no standalone meaning: bare numbers, arrows, separators. */
const NOISE = /^(\d{1,3}|[↗→←·•|–—-]+)$/

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim()

/**
 * Cloudflare's Email Address Obfuscation (on for proxied sites) replaces
 * every address in served HTML with "[email protected]" plus the real
 * address XOR-encoded in a data-cfemail attribute: first byte is the key,
 * each following byte XOR key is one character. Decoding it here keeps the
 * index from storing (and the bot from repeating) the placeholder.
 */
export function decodeCfEmail(hex: string): string {
  const key = parseInt(hex.slice(0, 2), 16)
  let out = ''
  for (let i = 2; i < hex.length; i += 2) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key)
  }
  return out
}

/** Turn one portfolio page into a title + heading-delimited sections. */
export function extractPage(url: string, html: string): Doc {
  const $ = cheerio.load(html)
  const root = $('main').first().length ? $('main').first() : $('body')

  root.find('[data-cfemail]').each((_, el) => {
    const hex = $(el).attr('data-cfemail') ?? ''
    if (/^[0-9a-f]{4,}$/i.test(hex)) $(el).replaceWith(decodeCfEmail(hex))
  })

  root.find(REMOVE).remove()

  const h1 = collapse(root.find('h1').first().text())
  const titleTag = $('title').text().replace(/\s*[—|-]\s*Michael Rooney\s*$/, '').trim()
  const title = h1 || titleTag || url
  root.find('h1').remove()

  // Dated entries show their date in a <time> in the entry header. Stored
  // separately so every chunk of the page can carry it, not just the first.
  const timeEl = root.find('.entry-meta time, .entry-header time').first()
  const date = collapse(timeEl.text()) || undefined
  timeEl.remove()

  const sections: Section[] = [{ heading: '', paragraphs: [] }]
  let line = ''

  const push = (text: string) => {
    if (text && !NOISE.test(text)) sections[sections.length - 1].paragraphs.push(text)
  }

  const endLine = () => {
    push(collapse(line))
    line = ''
  }

  const walk = (node: AnyNode) => {
    if (node.type === 'text') {
      line += node.data
      return
    }
    if (node.type !== 'tag') return
    const el = node as Element
    const tag = el.tagName.toLowerCase()

    if (HEADING.has(tag)) {
      endLine()
      sections.push({ heading: collapse($(el).text()), paragraphs: [] })
      return
    }
    if (tag === 'pre') {
      endLine()
      push($(el).text().replace(/\n{3,}/g, '\n\n').trim())
      return
    }
    if (tag === 'tr') {
      // One table row = one line: "Jun 8, 2026 · Session 1 — Scaffold… · 4.5 · 4.5"
      endLine()
      push(
        $(el).children('td, th')
          .map((_, cell) => collapse($(cell).text()))
          .get()
          .filter(Boolean)
          .join(' · '),
      )
      return
    }

    const block = BLOCK.has(tag)
    if (block) endLine()
    for (const child of el.children) walk(child)
    if (block) endLine()
  }

  for (const child of root.get(0)?.children ?? []) walk(child)
  endLine()

  return {
    url,
    title,
    date,
    source: 'site',
    sections: sections.filter((s) => s.paragraphs.length > 0),
  }
}
