export type Sources = {
  sitemap: string
  /** Extra pages to index that the sitemap doesn't list. */
  includeUrls: string[]
  /** Exact URLs to skip, e.g. "https://michaelrooney.dev/journal.html" */
  excludeUrls: string[]
  /**
   * Pages (and how many of their leading sections) combined into the single
   * "overview" passage the Worker includes with every portfolio answer, so
   * broad questions ("describe Mike", "summarize his projects") have
   * something to answer from.
   */
  overview: { url: string; sections?: number }[]
}

/** A page after cleanup, before chunking. */
export type Doc = {
  url: string
  title: string
  /** Publication date as shown on the page ("May 28, 2026"), if it has one. */
  date?: string
  source: 'site'
  sections: Section[]
}

export type Section = {
  /** Nearest h2/h3 above this text; '' for the intro. */
  heading: string
  paragraphs: string[]
}

/** One unit of the index: what gets embedded and stored. */
export type Chunk = {
  id: string
  url: string
  title: string
  heading: string
  source: 'site'
  /** Embedded text: "Title › Heading" line + body. Also stored as metadata. */
  text: string
  chars: number
  /** Rough estimate (chars / 4). The embedding model reads at most 512. */
  estTokens: number
}
