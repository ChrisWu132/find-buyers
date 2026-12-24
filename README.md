# Find Buyers

Find people who are asking for a product like yours, or are fed up with a rival. Works inside Claude, ChatGPT, Codex, Cursor and any other agent that speaks MCP.

```bash
claude mcp add --transport http find-buyers https://anvolworks.com/find/mcp
```

Then ask: "Find people who want a note taking app or are leaving Evernote. Show me the posts and draft a reply for each."

No account and no key. You can also try it at https://anvolworks.com/find/.

## What it returns

For each post: the exact words, why it was picked, where it is, the date and the link. It searches Hacker News, Bluesky and Lemmy, up to 180 days back. It does not search Reddit, X or LinkedIn.

`find_people_asking` picks posts with plain text rules (`src/find.js`), and your agent does the final reading. The web page and the paid daily watch use a small model for that step. In our tests about one result in four was still not a buyer, so read the quote before you reply. It can also find nobody: when we searched for buyers of our own agent check, there were none.

When a source did not answer, the result says so: `sources_not_answering` was not searched at all, `sources_partly_answering` only for some of the words. The web page, the watch page and the feed say it too.

It never posts or messages anyone.

## Daily watch

$19 for 30 days, checked every day, read by you, a feed or your agent. It does not renew. Details: https://anvolworks.com/find/#price

## Run it yourself

It is one Cloudflare Worker. Create a D1 database, run `schema.sql`, put its id in `wrangler.jsonc`, then `wrangler deploy`. Tests: `node --test`.

MIT. Made by [Anvol, Inc.](https://anvolworks.com)
