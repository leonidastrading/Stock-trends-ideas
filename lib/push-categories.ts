/** The kinds of phone alert (ntfy), each switched on or off in Settings → Phone alerts. Pure, safe for the browser. */
export const PUSH_CATEGORIES = [
  { id: "cards", label: "New promoted cards", about: "each new promoted card from the scout's desks" },
  { id: "stories", label: "Story-desk trades", about: "cards the story desk writes on breaking news (often late)" },
  { id: "reviews", label: "After the catalyst", about: "the verdict on a card once its catalyst has passed" },
  { id: "lossreview", label: "What went wrong", about: "a card's stock fell 10% or more against it in the last three days: the cause and a paragraph on what went wrong" },
  { id: "invalidation", label: "Invalidation met", about: "a card's invalidation condition is met; its paper trade exits at the next open" },
  { id: "halts", label: "Halts and material 8-Ks", about: "a trading halt or a material 8-K on a stock with an open card (top priority)" },
  { id: "news", label: "Breaking news", about: "a headline on a stock with an open card, or a big story" },
  { id: "moves", label: "Big price moves", about: "a stock with an open card, or a big name, moving hard, with the reason if one is found" },
  { id: "filingwatch", label: "Late or missing reports", about: "filing watch: a report past due, a late-filing notice or other red flag" },
  { id: "filingdiff", label: "Filing changes", about: "a 10-K or 10-Q on an open card's company that changed materially from a year earlier" },
  { id: "crowding", label: "Trim / cover signals", about: "an open card's stock got crowded: a signal to trim a long or cover a short (paper only)" },
  { id: "options", label: "Options positioning", about: "a large new options position on a watched stock" },
  { id: "preearnings", label: "Pre-earnings warnings", about: "warning signs on a stock reporting in the next five sessions" },
  { id: "pharma", label: "Pharma: FDA letters and petitions", about: "an FDA rejection letter or a short seller's citizen petition on a watched drug company" },
  { id: "trump", label: "Trump posts", about: "a Trump post that names companies or moves a sector" },
  { id: "rumors", label: "Rumors that came true", about: "a logged rumor that later proved right" },
  { id: "system", label: "System problems", about: "a failed job, empty AI credit, or a sign-in about to expire" },
] as const;

export type PushCategory = (typeof PUSH_CATEGORIES)[number]["id"];
export const PUSH_IDS = PUSH_CATEGORIES.map((c) => c.id) as PushCategory[];
