# 0041 — The app kit has a viewer for knowledge catalogs

Status: Accepted (2026-12). Preview, like the rest of the kit.

## Context

Gezel ships its Help as a `.gezk` catalog and reads it in the same view as any
other catalog. Apps built beside Gezel want the same: Linie, a security
scanner, will ship its help and a security reference as catalogs. The reader
in `@bendyline/gezel-knowledge` is published. The view is not: `KnowledgeView`
lives in the private UI package and is tied to the daemon's client, the view
stack, the theme and the chat composer.

## Decision

**`KnowledgeCatalogViewer` is in `@bendyline/gezel-app-kit/react`.** It shows
one catalog: topics, documents, search and the article. Gezel's own Knowledge
and Help areas use it too, so there is one copy to keep right.

**It reads through `KnowledgeCatalogSource`, not `AiHost`.** Five calls, which
Gezel's client and `CatalogHandle` can both answer. Reading needs no model, no
provider and no AI switched on, so help works in an app whose AI is off. A
search result may carry more than the viewer knows, such as a photo, and comes
back to the app as it was.

**The app draws the article.** `renderArticle` gets the Markdown. The kit keeps
its promise of no runtime dependencies, and each app decides what an article
may do: which links work and whether images load. The viewer itself follows
`knowledge:` links only.

**The app holds the open article.** So it can link to one, and put it in its
own history.

**The layout follows the width of the viewer**, with container queries, not the
width of the window. An app may put it beside a sidebar or in a dialog.

## Alternatives considered

**Publish `KnowledgeView` as it is.** It would take the UI package's query
cache, event bus and stylesheet along.

**Render the article in the kit, with Squisq as an optional peer.** Less work
for an app, but the kit would choose the policy for links and images, and
every app would need the kit's version of Squisq.

**Add browsing to `AiKnowledgeAPI`.** Every `AiHost` and the Electron bridge
would have to carry it, and it would disappear while AI is off.

## Consequences

- The UI package depends on the kit. `KnowledgeView` keeps what only Gezel has:
  the choice of catalog, the view stack, marks, media and citations.
- The kit is published, so a change made for Gezel's own view is a change to
  other apps. The surface test pins what it exports.
- An app answers the five calls itself. If a second app writes the same adapter
  over `CatalogHandle`, the adapter belongs in `@bendyline/gezel-knowledge`.
