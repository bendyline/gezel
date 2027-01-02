# @bendyline/gezel-app-kit

AI for your own app, on [Gezel](https://github.com/bendyline/gezel). Turn AI on, connect to the person's Gezel or run one inside your app, pick and download a local model, manage knowledge catalogs, and chat with tools your app runs, with the settings and the chat already drawn.

**Preview.** The surface may change between minor versions until DocBlocks ships on it.

It has four layers, and you take the ones you need:

| Entry | What it is | Runs in |
| --- | --- | --- |
| `@bendyline/gezel-app-kit` | The AI port: `AiHost`, its types, and the parsers that bound every value crossing a process boundary | Anywhere |
| `@bendyline/gezel-app-kit/host` | `createKitHost`: an `AiHost` over a [Gezel app SDK](../app-sdk/README.md) connection | Electron main, a Capacitor webview |
| `@bendyline/gezel-app-kit/electron-main`, `/electron-preload` | Carries an `AiHost` across Electron's process boundary | Electron |
| `@bendyline/gezel-app-kit/react` | `<AiSettings>`, `<KnowledgeCatalogs>`, `<KnowledgeCatalogViewer>`, `<EnginePill>`, `<GezelLinkSetting>`, `<Chat>` and their pieces, plus hooks to draw your own | A renderer |
| `@bendyline/gezel-app-kit/testing` | A fake `AiHost` for interface tests, and a contract suite for any `AiHost` | Tests |

The kit imports neither Electron nor, at build time, the SDK: your app makes the connections and hands the kit what they return. The host loads one SDK function, `knowledgeContext`, from `@bendyline/gezel-app-sdk/browser` when knowledge or chat first needs it.

## Install

```bash
npm install @bendyline/gezel-app-kit @bendyline/gezel-app-sdk
```

React 18 or 19 is a peer dependency of `./react` only.

## An Electron app

**Main process.** Make a host from SDK connections, start it, and serve it to your windows:

```ts
import { BrowserWindow, ipcMain } from 'electron';
import { connectDesktopEmbedding, detectGezel } from '@bendyline/gezel-app-sdk/host';
import { createKitHost } from '@bendyline/gezel-app-kit/host';
import { registerAiHostIpc } from '@bendyline/gezel-app-kit/electron-main';

const embedding = {
  appId: 'sentinel',
  appName: 'Sentinel',
  tokenStorage, // owner-only file, never settings.json
  host: { home: privateGezelHome, nativeBinDir, distributionProfile: 'store' },
  hostWhenRefused: true,
};

const ai = createKitHost({
  connector: {
    detect: async () => {
      const found = await detectGezel();
      return { installed: found.installed, running: found.running, version: found.version ?? null, canHost: true };
    },
    connect: (request) => connectDesktopEmbedding(embedding, request),
    forget: () => tokenStorage.delete('sentinel'),
  },
  preferences: preferenceStore, // { read(), write(preferences) }
  wording: { appName: 'Sentinel' },
});
await ai.start();

registerAiHostIpc({
  host: ai,
  ipcMain,
  isTrustedSender: (event) => event.senderFrame?.url.startsWith('app://sentinel/') === true,
  renderers: () => BrowserWindow.getAllWindows().map((window) => window.webContents),
});
```

**Preload.** Bundle it (a sandboxed preload cannot load ES modules), then expose the bridge:

```ts
import { contextBridge, ipcRenderer } from 'electron';
import { createAiHostBridge } from '@bendyline/gezel-app-kit/electron-preload';

contextBridge.exposeInMainWorld('sentinelAi', createAiHostBridge({ ipcRenderer, appName: 'Sentinel' }));
```

**Renderer.**

```tsx
import { AiProvider, AiSettings } from '@bendyline/gezel-app-kit/react';
import '@bendyline/gezel-app-kit/react/styles.css';

<AiProvider host={window.sentinelAi} labels={{ appName: 'Sentinel' }}>
  <AiSettings />
</AiProvider>;
```

## What the host promises

Three rules, each tested in `src/host/kit-host.test.ts`:

- **Opt-out starts nothing.** While AI is off nothing is connected, contacted or hosted. Settings may still ask whether the person's own Gezel is installed.
- **Only a gesture can prompt.** Startup and switching AI on reuse a stored grant, then host privately. The consent handshake with the person's Gezel runs only from `connect()`, which `<AiSettings>` calls from a click.
- **Every operation ends exactly once.** A model install, a chat or a tool turn ends with one result, whether it finished, failed, was cancelled, timed out, or lost its provider.

A renderer that reloads, navigates, crashes or closes has its downloads, chats and turns cancelled by the bridge.

## Knowledge and chat

`<KnowledgeCatalogs>` manages the person's catalogs, and `<KnowledgeSources knowledge={…}>` says which ones informed a piece of output. `<Chat>` is a whole chat: each message runs as a tool turn where the model can, with your tools and the person's catalogs, and as a plain chat otherwise.

```tsx
import { Chat, KnowledgeCatalogs, createMemoryChatStore } from '@bendyline/gezel-app-kit/react';

const store = createMemoryChatStore(); // or a ChatStore over your own files

<AiProvider host={window.sentinelAi}>
  <KnowledgeCatalogs />
  <Chat
    instructions="You help review this case's documents."
    store={store}
    tools={[
      {
        definition: {
          name: 'read_document',
          description: 'Read one document of the case by its path.',
          parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
        run: async ({ path }) => ({ text: await readDocument(String(path)) }),
      },
    ]}
  />
</AiProvider>;
```

`useChatSession()` gives the same chat without markup. For a single request with no conversation, `chatOnce(host, request)` from the root entry runs it to its end.

## Reading a catalog

`<KnowledgeCatalogViewer>` shows one catalog: topics, documents, search and the article. It needs no AI and no `<AiProvider>`, so your app's own help can be a `.gezk` file.

```tsx
import { KnowledgeCatalogViewer } from '@bendyline/gezel-app-kit/react';

const [documentId, setDocumentId] = useState<string | null>('welcome');

<KnowledgeCatalogViewer
  catalog={{ id: 'help', publisherId: 'sentinel', version: '1.0.0', name: 'Sentinel Help' }}
  source={helpSource}
  documentId={documentId}
  onOpenDocument={setDocumentId}
  renderArticle={({ markdown }) => <MyMarkdown text={markdown} linkSchemes={['knowledge']} />}
/>;
```

`source` is a `KnowledgeCatalogSource`: `topics`, `documents`, `read`, `search` and, for an A–Z index, `initials`. Answer them with `CatalogHandle` from `@bendyline/gezel-knowledge` in your main process. With `fields`, the viewer shows what an article says of the catalog's [typed fields](https://github.com/bendyline/gezel/blob/main/docs/knowledge-fields.md); return only those a reader should see. To show a part of a catalog, have the source pass a `filter` on in every call. Keep the same object between renders, and make a new one for another filter. Your renderer decides which links and images work; the viewer follows `knowledge:` links between articles. It fills its parent, so give that a height.

Gezel's own Knowledge area is this viewer. Its additions go through props you can use too: `header` for a choice of catalogs, `articleActions` and `articleLead` around an article, `renderHitImage` for a picture beside a search result, and `initialExpandedTopics` to remember what was open.

## Adding and removing models

`<ModelLibraryView>` lists the models that are on this computer or downloading, and opens a dialog that adds more. It takes a `ModelLibrary`, which `createKitHost` offers as `host.library`, so it also works without an `<AiProvider>`:

```tsx
import { ModelLibraryView } from '@bendyline/gezel-app-kit/react';

<ModelLibraryView
  library={window.sentinelAi.library}
  mode="simple" // or "advanced": every engine and quantization
  chosenId={modelId}
  onChoose={(model) => setModelId(model?.id ?? null)}
/>;
```

Inside `<AiSettings>`, `models="simple"` does the same. `renderDialog` draws the dialog with your own. A download belongs to the host, so it goes on when the dialog or the window closes. An app that reaches models in its own way makes a library with `createModelLibrary` from `./host`; for tests there is `createFakeModelLibrary`.

`createModelLibrary({ commandLines: true, … })` adds a tab for the models of Claude Code and Codex, if the person is signed in to them. Those run in the cloud, so ask the person before your app uses one: each model says `runsOn` and `company`.

## Showing what AI does

`<EnginePill>` is a light for your title bar: a bar with the share of memory that your app's models hold and what everything else uses, and on a click, which models they are, how many requests each works on at once, and when an idle one unloads. It needs no `<AiProvider>`.

```tsx
import { EnginePill } from '@bendyline/gezel-app-kit/react';

<EnginePill read={readActivity} />;
```

`read` returns what `readAiActivity(connection?.app ?? null)` from `@bendyline/gezel-app-sdk/host` answers; in an Electron app, pass that through a channel of your own. It is asked every few seconds, so do not make a connection for it: without one, it still says what other programs use. Return null when you cannot know, and nothing is drawn. Keep the same function between renders.

The pill takes its color from the bar around it. Its panel uses the `--gk-*` tokens. In a frameless Electron window, give `.gk-engine` `-webkit-app-region: no-drag`.

## Using the person's own Gezel too

`<GezelLinkSetting>` is a checkbox, "Connect to Gezel", for an app that runs models itself and can also use the Gezel app the person has. It shows the code to type into Gezel, and says who runs models while Gezel is closed. It needs no `<AiProvider>`.

```tsx
import { GezelLinkSetting } from '@bendyline/gezel-app-kit/react';

<GezelLinkSetting
  appName="Sentinel"
  enabled={settings.useGezel}
  state={linkState}
  onChange={(on) => (on ? connect() : disconnect())}
  onTryAgain={connect}
  onLearnMore={() => openHelp('gezel')}
/>;
```

The state is what `createGezelLink()` from `@bendyline/gezel-app-sdk/host` reports. In an Electron app, keep the link in a process with Node, send its state to the page, and check it there with `parseAiGezelLinkState`. Never send the permission to the page.

## Your own design

`useAiSettings()` returns the status, preferences, models and the actions behind every control. Draw it yourself, or place the pieces in your layout:

```tsx
const settings = useAiSettings();
<>
  <AiEnableControls settings={settings} />
  <ModelPicker settings={settings} />
  <ModelDownloads settings={settings} />
  <ProviderSwitch settings={settings} />
</>;
```

The stylesheet is optional. Every color, size and radius comes from a `--gk-*` token, so you can style the kit by setting tokens on an ancestor:

```css
.my-shell {
  --gk-accent: var(--my-accent);
  --gk-text: var(--my-text);
  --gk-border: var(--my-border);
}
```

Every string is in `labels`; pass the ones you want to change. Measured scores (`measuredScore`, `measuredDetail`) and the low-score caution (`lowScoreWarning`) are off unless you set them.

## Testing

```ts
import { aiHostContract, createFakeAiHost } from '@bendyline/gezel-app-kit/testing';

// Your interface against an in-memory host:
render(<AiProvider host={createFakeAiHost({ models })}><MySettings /></AiProvider>);

// Your own AiHost against the contract the kit relies on:
for (const check of aiHostContract({ create: () => makeMyHost() })) it(check.name, check.run);
```

## License

MIT
